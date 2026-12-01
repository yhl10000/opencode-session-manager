use crate::{
    discovery::{Discovery, is_v2},
    dto::ForkResult,
    error::{BackendError, Result},
    launcher::validate_session_id,
    rename::with_session_api,
};
use std::path::Path;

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
    let session_id =
        with_session_api(discovery, &source, |api| api.fork(id, before)).map_err(|error| {
            match error {
                BackendError::Rename(message) => BackendError::Fork(message),
                other => other,
            }
        })?;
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
