use crate::{grouping::normalized_directory, launcher::validate_session_id};
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    net::IpAddr,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_FRAME: usize = 1024 * 1024;

pub(crate) fn validated_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let local = url
        .host_str()
        .and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback());
    (local
        && url.scheme() == "http"
        && url.port().is_some()
        && url.path() == "/"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum State {
    Connecting,
    Online,
    Disconnected,
    Unauthorized,
    Unsupported,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    pub id: String,
    pub parent_id: Option<String>,
    title: String,
    directory: String,
    project_id: Option<String>,
    worktree: Option<String>,
    agent: Option<String>,
    model: Option<String>,
    provider: Option<String>,
    pub status: &'static str,
    pub outcome: Option<String>,
    updated_at: Option<u64>,
    tool: Option<String>,
    activity: Option<&'static str>,
    pub delegated: bool,
    pub can_open: bool,
    #[serde(skip)]
    tool_id: Option<String>,
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn safe_id(value: &Value) -> Option<String> {
    let id = value.as_str()?;
    validate_session_id(id).ok()?;
    Some(id.to_owned())
}

fn valid_outcome(value: &Value) -> Option<String> {
    matches!(value.as_str(), Some("succeeded" | "failed" | "interrupted"))
        .then(|| text(value))
        .flatten()
}

impl Session {
    fn new(id: String, data: &Value) -> Self {
        Self {
            id,
            parent_id: safe_id(&data["parentID"]),
            title: text(&data["title"]).unwrap_or_default(),
            directory: text(&data["location"]["directory"]).unwrap_or_default(),
            project_id: text(&data["projectID"]),
            worktree: None,
            agent: text(&data["agent"]),
            model: text(&data["model"]["id"]),
            provider: text(&data["model"]["providerID"]),
            status: "unknown",
            outcome: valid_outcome(&data["outcome"]),
            updated_at: data["time"]["updated"].as_u64(),
            tool: None,
            activity: None,
            delegated: false,
            can_open: false,
            tool_id: None,
        }
    }

    fn clear_tool(&mut self) {
        self.tool = None;
        self.tool_id = None;
    }
}

#[derive(Default)]
pub(crate) struct InstanceData {
    pub sessions: BTreeMap<String, Session>,
    pub worktrees: BTreeMap<String, Vec<String>>,
}

impl InstanceData {
    pub fn replace(&mut self, list: Vec<Value>, active: &Value) {
        self.sessions = list
            .into_iter()
            .filter_map(|row| {
                let id = safe_id(&row["id"])?;
                let session = Session::new(id.clone(), &row);
                Some((id, session))
            })
            .collect();
        self.reconcile_active(active);
    }

    pub fn reconcile_active(&mut self, active: &Value) -> bool {
        let before = self.sessions.len();
        if let Some(active) = active.as_object() {
            for id in active.keys().filter(|id| validate_session_id(id).is_ok()) {
                self.sessions
                    .entry(id.clone())
                    .or_insert_with(|| Session::new(id.clone(), &Value::Null));
            }
        }
        let mut changed = self.sessions.len() != before;
        for (id, session) in &mut self.sessions {
            let status = match active.get(id) {
                Some(entry)
                    if entry["type"] == "running" && matches!(session.status, "busy" | "retry") =>
                {
                    session.status
                }
                Some(entry) if entry["type"] == "running" => "running",
                Some(_) => "unknown",
                None => "idle",
            };
            if status != session.status {
                session.status = status;
                if status == "idle" {
                    session.clear_tool();
                }
                changed = true;
            }
        }
        changed
    }

    pub fn apply(&mut self, event: &Value) -> bool {
        let data = &event["data"];
        let Some(id) = safe_id(&data["sessionID"]) else {
            return false;
        };
        let Some(kind) = event["type"].as_str() else {
            return false;
        };
        if kind == "session.deleted" {
            return self.sessions.remove(&id).is_some();
        }
        if kind == "session.created" {
            let existing = self
                .sessions
                .entry(id.clone())
                .or_insert_with(|| Session::new(id.clone(), data));
            if existing.directory.is_empty() {
                let mut created = Session::new(id, data);
                created.status = existing.status;
                created.outcome = existing.outcome.take();
                *existing = created;
            }
            if existing.status == "unknown" {
                existing.status = "idle";
            }
            existing.updated_at = existing
                .updated_at
                .or_else(|| event["created"].as_u64())
                .or_else(|| Some(now()));
            return true;
        }
        let allow_placeholder = matches!(kind, "session.status" | "session.execution.started");
        if !self.sessions.contains_key(&id) && allow_placeholder {
            self.sessions
                .insert(id.clone(), Session::new(id.clone(), &Value::Null));
        }
        let Some(session) = self.sessions.get_mut(&id) else {
            return false;
        };
        match kind {
            "session.status" => {
                session.status = match data["status"]["type"].as_str() {
                    Some("busy") => "busy",
                    Some("retry") => "retry",
                    Some("idle") => "idle",
                    _ => "unknown",
                };
                if session.status == "idle" {
                    session.clear_tool();
                }
            }
            "session.idle" => {
                session.status = "idle";
                session.clear_tool();
            }
            "session.execution.started" => {
                session.status = "busy";
                session.clear_tool();
                session.activity = Some("executionStarted");
            }
            "session.execution.succeeded"
            | "session.execution.failed"
            | "session.execution.interrupted" => {
                session.status = "idle";
                session.outcome = kind.rsplit('.').next().map(str::to_owned);
                session.clear_tool();
                session.activity = Some("executionEnded");
            }
            "session.retry.scheduled" => {
                session.status = "retry";
                session.clear_tool();
                session.activity = Some("retryScheduled");
            }
            "session.step.started" => {
                session.agent = text(&data["agent"]);
                session.model = text(&data["model"]["id"]);
                session.provider = text(&data["model"]["providerID"]);
                session.activity = Some("modelStep");
            }
            "session.agent.selected" => session.agent = text(&data["agent"]),
            "session.model.selected" => {
                session.model = text(&data["model"]["id"]);
                session.provider = text(&data["model"]["providerID"]);
            }
            "session.renamed" => session.title = text(&data["title"]).unwrap_or_default(),
            "session.moved" => {
                session.directory = text(&data["location"]["directory"]).unwrap_or_default();
                session.project_id = text(&data["projectID"]);
            }
            "session.tool.input.started" => {
                session.tool = text(&data["name"]);
                session.tool_id = text(&data["id"]);
                session.activity = Some("toolPreparing");
            }
            "session.tool.called" if session.tool_id.as_deref() == data["id"].as_str() => {
                session.activity = Some("toolRunning");
            }
            "session.tool.success" | "session.tool.failed"
                if session.tool_id.as_deref() == data["id"].as_str() =>
            {
                session.clear_tool();
                session.activity = Some("toolEnded");
            }
            _ => return false,
        }
        session.updated_at = Some(
            session
                .updated_at
                .unwrap_or(0)
                .max(event["created"].as_u64().unwrap_or_else(now)),
        );
        true
    }

    pub fn view(&self, state: State, local: bool) -> Vec<Session> {
        self.sessions
            .values()
            .cloned()
            .map(|mut row| {
                if let Some(paths) = row
                    .project_id
                    .as_ref()
                    .and_then(|id| self.worktrees.get(id))
                {
                    let directory = normalized_directory(&row.directory);
                    row.worktree = paths
                        .iter()
                        .filter(|path| {
                            let path = normalized_directory(path);
                            directory == path
                                || directory.strip_prefix(&path).is_some_and(|suffix| {
                                    suffix.starts_with('/') || path.ends_with('/')
                                })
                        })
                        .max_by_key(|path| path.len())
                        .cloned();
                }
                row.can_open = state == State::Online && local && !row.directory.is_empty();
                if state != State::Online {
                    row.status = "unknown";
                    row.clear_tool();
                }
                row
            })
            .collect()
    }
}

#[derive(Default)]
pub(crate) struct FrameReader {
    line: Vec<u8>,
    data: Vec<u8>,
    event: Option<String>,
    skipping: bool,
    line_content: bool,
}

impl FrameReader {
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<Value> {
        let mut frames = Vec::new();
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            let (line, ended) = part
                .strip_suffix(b"\n")
                .map_or((part, false), |line| (line, true));
            self.line_content |= line.iter().any(|byte| *byte != b'\r');
            if !self.skipping && self.line.len() + self.data.len() + line.len() > MAX_FRAME {
                self.skipping = true;
                self.data.clear();
                self.event = None;
            }
            if !self.skipping {
                self.line.extend_from_slice(line);
            }
            if !ended {
                continue;
            }
            if !self.line_content {
                if let Ok(mut value) = serde_json::from_slice::<Value>(&self.data)
                    && let Some(fields) = value.as_object_mut()
                {
                    if let Some(event) = self.event.take() {
                        fields.entry("type").or_insert(Value::String(event));
                    }
                    frames.push(value);
                }
                self.data.clear();
                self.event = None;
                self.skipping = false;
            } else if !self.skipping {
                let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
                if let Some(value) = line.strip_prefix(b"data:") {
                    self.data
                        .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
                    self.data.push(b'\n');
                } else if let Some(value) = line.strip_prefix(b"event:") {
                    self.event = std::str::from_utf8(value)
                        .ok()
                        .map(|value| value.trim().to_owned());
                }
            }
            self.line_content = false;
            self.line.clear();
        }
        frames
    }
}
