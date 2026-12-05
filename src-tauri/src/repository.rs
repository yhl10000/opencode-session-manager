use crate::{
    dto::{Catalog, ForkPoints, PreviewMessage, SessionDetail, SessionSummary},
    error::{BackendError, Result},
    grouping::group_directories,
    preview,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row};
use std::{path::PathBuf, time::Duration};

#[derive(Debug, Clone)]
pub struct Repository {
    path: PathBuf,
    version: String,
}

const SESSION_FIELDS: &str = "s.id,s.project_id,coalesce(s.title,''),s.directory,s.time_created,s.time_updated,
    coalesce(counts.amount,0),
    CASE WHEN json_valid(s.model) THEN coalesce(json_extract(s.model,'$.id'),json_extract(s.model,'$.modelID')) ELSE s.model END,
    CASE WHEN json_valid(s.model) THEN json_extract(s.model,'$.providerID') ELSE NULL END,
    CASE WHEN coalesce(s.tokens_input,0)+coalesce(s.tokens_output,0)+coalesce(s.tokens_reasoning,0)+coalesce(s.tokens_cache_read,0)+coalesce(s.tokens_cache_write,0)>0
    THEN coalesce(s.tokens_input,0)+coalesce(s.tokens_output,0)+coalesce(s.tokens_reasoning,0)+coalesce(s.tokens_cache_read,0)+coalesce(s.tokens_cache_write,0) ELSE NULL END,
    s.parent_id";

const LATEST_ASSISTANT: &str = "SELECT json_object('model',json_extract(data,'$.modelID'),'provider',json_extract(data,'$.providerID'))
    FROM message WHERE session_id=?1 AND json_valid(data) AND json_extract(data,'$.role')='assistant'
    ORDER BY time_created DESC,id DESC LIMIT 1";

const LATEST_ASSISTANT_V2: &str = "SELECT json_object('model',json_extract(data,'$.model.id'),'provider',json_extract(data,'$.model.providerID'))
    FROM session_message WHERE session_id=?1 AND json_valid(data) AND type='assistant'
    ORDER BY seq DESC LIMIT 1";

fn uses_v2(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_v2')",
        [],
        |row| row.get(0),
    )?)
}

#[derive(serde::Deserialize)]
struct AssistantMetadata {
    model: Option<String>,
    provider: Option<String>,
}

impl Repository {
    pub(crate) fn version(&self) -> &str {
        &self.version
    }

    pub fn database_path(&self) -> &std::path::Path {
        &self.path
    }

    pub const fn new(path: PathBuf, version: String) -> Self {
        Self { path, version }
    }

    pub fn connect(&self) -> Result<Connection> {
        let connection = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        connection.busy_timeout(Duration::from_secs(3))?;
        connection.pragma_update(None, "query_only", true)?;
        Ok(connection)
    }

    pub fn catalog(&self) -> Result<Catalog> {
        let mut db = self.connect()?;
        let transaction = db.transaction()?;
        let v2 = uses_v2(&transaction)?;
        let (sessions_table, messages_table) = if v2 {
            ("session_v2", "session_message")
        } else {
            ("session", "message")
        };
        let sql = format!("WITH counts AS (SELECT session_id,count(*) amount FROM {messages_table} GROUP BY session_id)
            SELECT {SESSION_FIELDS} FROM {sessions_table} s LEFT JOIN counts ON counts.session_id=s.id ORDER BY s.time_updated DESC,s.id DESC");
        let mut sessions = transaction
            .prepare(&sql)?
            .query_map([], summary_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for session in &mut sessions {
            supplement_model(&transaction, session, v2)?;
        }
        let projects = group_directories(&mut sessions);
        Ok(Catalog {
            database_path: self.path.to_string_lossy().into_owned(),
            opencode_version: self.version.clone(),
            projects,
            sessions,
        })
    }

    pub fn detail(&self, id: &str) -> Result<SessionDetail> {
        let mut db = self.connect()?;
        let transaction = db.transaction()?;
        let v2 = uses_v2(&transaction)?;
        let mut session = read_session(&transaction, id, v2)?;
        group_directories(std::slice::from_mut(&mut session));
        let (preview, preview_truncated) = preview::read(&transaction, &session, v2)?;
        Ok(SessionDetail {
            session,
            preview,
            preview_truncated,
        })
    }

    fn fork_connection(&self) -> Result<Connection> {
        let db = self.connect()?;
        if !crate::discovery::is_v2(&self.version) || !uses_v2(&db)? {
            return Err(BackendError::Fork("Forking requires OpenCode V2".into()));
        }
        Ok(db)
    }

    pub fn fork_points(
        &self,
        id: &str,
        before_seq: Option<i64>,
        search: &str,
    ) -> Result<ForkPoints> {
        crate::launcher::validate_session_id(id)?;
        let db = self.fork_connection()?;
        let session_exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM session_v2 WHERE id=?1)",
            [id],
            |row| row.get(0),
        )?;
        if !session_exists {
            return Err(BackendError::MissingSession(id.into()));
        }
        let search: String = search.trim().chars().take(200).collect();
        let mut query = db.prepare(
            "WITH candidates AS (
                 SELECT id,time_created,seq,CASE WHEN json_valid(data) THEN json_extract(data,'$.text') END AS body
                 FROM session_message WHERE session_id=?1 AND type='user' AND (?2 IS NULL OR seq<?2)
             )
             SELECT id,time_created,seq,substr(body,max(1,instr(lower(body),lower(?3))-48),240)
             FROM candidates WHERE typeof(body)='text' AND trim(body,char(9,10,13,32))<>''
             AND (?3='' OR instr(lower(body),lower(?3))>0)
             ORDER BY seq DESC LIMIT 26",
        )?;
        let mut rows = query
            .query_map(rusqlite::params![id, before_seq, search], |row| {
                Ok((
                    row.get::<_, i64>(2)?,
                    PreviewMessage {
                        id: row.get(0)?,
                        role: "user".into(),
                        created_at: row.get(1)?,
                        text: row.get(3)?,
                    },
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let next_before_seq = if rows.len() > 25 {
            rows.pop();
            rows.last().map(|(seq, _)| *seq)
        } else {
            None
        };
        Ok(ForkPoints {
            messages: rows.into_iter().map(|(_, message)| message).collect(),
            next_before_seq,
        })
    }

    pub(crate) fn fork_boundary_exists(&self, id: &str, message: &str) -> Result<bool> {
        Ok(self.fork_connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM session_message WHERE session_id=?1 AND id=?2 AND type='user')",
            [id, message], |row| row.get(0),
        )?)
    }

    pub fn fork_ids(&self, source: &str, before: Option<&str>) -> Result<Vec<String>> {
        let db = self.connect()?;
        let supported: bool = db.query_row(
            "SELECT count(*)=2 FROM pragma_table_info('session_v2') WHERE name IN ('fork_session_id','fork_boundary')",
            [], |row| row.get(0),
        )?;
        if !supported {
            return Ok(Vec::new());
        }
        let mut statement = db.prepare(
            "SELECT id FROM session_v2 WHERE fork_session_id=?1 AND CASE WHEN json_valid(fork_boundary) THEN
              ((?2 IS NULL AND json_extract(fork_boundary,'$.type')='through') OR
               (?2 IS NOT NULL AND json_extract(fork_boundary,'$.type')='before' AND
                json_extract(fork_boundary,'$.messageID')=?2)) ELSE 0 END ORDER BY id",
        )?;
        let ids = statement.query_map(rusqlite::params![source, before], |row| row.get(0))?;
        Ok(ids.collect::<std::result::Result<_, _>>()?)
    }

    pub fn session(&self, id: &str) -> Result<SessionSummary> {
        let db = self.connect()?;
        read_session(&db, id, uses_v2(&db)?)
    }
}

fn read_session(db: &Connection, id: &str, v2: bool) -> Result<SessionSummary> {
    let (sessions_table, messages_table) = if v2 {
        ("session_v2", "session_message")
    } else {
        ("session", "message")
    };
    let sql = format!("WITH counts AS (SELECT session_id,count(*) amount FROM {messages_table} WHERE session_id=?1 GROUP BY session_id)
        SELECT {SESSION_FIELDS} FROM {sessions_table} s LEFT JOIN counts ON counts.session_id=s.id WHERE s.id=?1");
    let mut session = db
        .query_row(&sql, [id], summary_row)
        .optional()?
        .ok_or_else(|| BackendError::MissingSession(id.into()))?;
    supplement_model(db, &mut session, v2)?;
    Ok(session)
}

fn summary_row(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    Ok(SessionSummary {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        directory: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        message_count: row.get(6)?,
        model: row.get(7)?,
        provider: row.get(8)?,
        tokens: row.get(9)?,
        parent_id: row.get(10)?,
    })
}

fn supplement_model(db: &Connection, session: &mut SessionSummary, v2: bool) -> Result<()> {
    if session.model.is_none() || session.provider.is_none() {
        let raw: Option<String> = db
            .query_row(
                if v2 {
                    LATEST_ASSISTANT_V2
                } else {
                    LATEST_ASSISTANT
                },
                [&session.id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(raw) = raw {
            let metadata: AssistantMetadata = serde_json::from_str(&raw).map_err(|error| {
                BackendError::Discovery(format!("Invalid assistant metadata: {error}"))
            })?;
            session.model = session.model.take().or(metadata.model);
            session.provider = session.provider.take().or(metadata.provider);
        }
    }
    Ok(())
}
