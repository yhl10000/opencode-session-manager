use crate::{
    discovery::{Discovery, is_v2},
    dto::ForkResult,
    error::{BackendError, Result},
    launcher::validate_session_id,
    rename::with_session_api,
};
use std::{collections::BTreeSet, path::Path};

pub fn fork(discovery: &Discovery, id: &str, before: Option<&str>) -> Result<ForkResult> {
    validate_session_id(id)?;
    let repository = &discovery.repository;
    if !is_v2(repository.version()) {
        return Err(BackendError::Fork("Forking requires OpenCode V2".into()));
    }
    let source = repository.session(id)?;
    if let Some(message) = before
        && (message.len() > 200
            || !message.starts_with("msg_")
            || !repository.fork_boundary_exists(id, message)?)
    {
        return Err(BackendError::Fork(
            "The selected message is no longer a fork point for this session".into(),
        ));
    }
    let existing: BTreeSet<_> = repository.fork_ids(id, before)?.into_iter().collect();
    let session_id = match with_session_api(discovery, &source, |api| api.fork(id, before)) {
        Ok(session_id) => session_id,
        Err(BackendError::ForkUnconfirmed) => {
            let mut created = repository
                .fork_ids(id, before)?
                .into_iter()
                .filter(|candidate| !existing.contains(candidate));
            let candidate = created.next().ok_or(BackendError::ForkUnconfirmed)?;
            if created.next().is_some() || validate_session_id(&candidate).is_err() {
                return Err(BackendError::ForkUnconfirmed);
            }
            candidate
        }
        Err(BackendError::Rename(message)) => return Err(BackendError::Fork(message)),
        Err(other) => return Err(other),
    };
    let forked = repository.session(&session_id).map_err(|_| {
        BackendError::Fork(
            "The new session was not visible in the discovered database; refresh before retrying"
                .into(),
        )
    })?;
    if forked.project_id != source.project_id
        || Path::new(&forked.directory).canonicalize()?
            != Path::new(&source.directory).canonicalize()?
    {
        return Err(BackendError::Fork("The new session was not in the original project and directory; refresh before retrying".into()));
    }
    let catalog = repository.catalog()?;
    Ok(ForkResult {
        catalog,
        session_id,
    })
}
