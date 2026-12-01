use crate::discovery::{Discovery, executable};
pub use crate::dto::LaunchMode;
use crate::error::{BackendError, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug)]
pub struct LaunchTarget {
    pub directory: String,
    pub session_id: String,
    pub opencode: PathBuf,
    pub powershell: PathBuf,
}

pub fn validate_session_id(id: &str) -> Result<()> {
    if !id.starts_with("ses_")
        || id.len() > 200
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return Err(BackendError::InvalidSession(id.into()));
    }
    Ok(())
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub fn terminal_arguments(target: &LaunchTarget, mode: LaunchMode) -> Result<Vec<String>> {
    build_terminal_arguments(target, mode, true)
}

fn build_terminal_arguments(
    target: &LaunchTarget,
    mode: LaunchMode,
    resume: bool,
) -> Result<Vec<String>> {
    validate_session_id(&target.session_id)?;
    if target
        .powershell
        .as_os_str()
        .to_string_lossy()
        .contains(';')
    {
        return Err(BackendError::UnsupportedExecutablePath(
            target.powershell.clone(),
        ));
    }
    let (arguments, retry_hint) = if resume {
        (
            format!(" --session {}", quote(&target.session_id)),
            "Check the session ID and directory",
        )
    } else {
        (String::new(), "Check the directory")
    };
    let script = format!(
        "$ErrorActionPreference = 'Stop'; try {{ Set-Location -LiteralPath {}; & {}{arguments}; if ($LASTEXITCODE -ne 0) {{ Write-Host ('OpenCode exited with code ' + $LASTEXITCODE + '. {retry_hint}, then retry.') -ForegroundColor Red }} }} catch {{ Write-Host ('Unable to open OpenCode session: ' + $_.Exception.Message + '. Check that OpenCode is installed and this directory is accessible.') -ForegroundColor Red }}",
        quote(&target.directory),
        quote(&target.opencode.to_string_lossy()),
    );
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let window = match mode {
        LaunchMode::Tab => "0",
        LaunchMode::Window => "new",
    };
    Ok(vec![
        "-w".into(),
        window.into(),
        "new-tab".into(),
        target.powershell.to_string_lossy().into_owned(),
        "-NoLogo".into(),
        "-NoExit".into(),
        "-EncodedCommand".into(),
        STANDARD.encode(bytes),
    ])
}

pub fn launch(discovery: &Discovery, id: &str, mode: LaunchMode) -> Result<String> {
    dispatch(discovery, id, mode, true)
}

pub fn launch_new(discovery: &Discovery, directory_session_id: &str) -> Result<String> {
    dispatch(discovery, directory_session_id, LaunchMode::Tab, false)
}

fn dispatch(discovery: &Discovery, id: &str, mode: LaunchMode, resume: bool) -> Result<String> {
    validate_session_id(id)?;
    let session = discovery.repository.session(id)?;
    if !std::path::Path::new(&session.directory).is_dir() {
        return Err(BackendError::MissingDirectory(session.directory));
    }
    if resume && !discovery.supports_session {
        return Err(BackendError::Discovery(
            "Installed OpenCode does not advertise --session".into(),
        ));
    }
    if !discovery.opencode.is_file() {
        return Err(BackendError::Executable(
            discovery.opencode.display().to_string(),
        ));
    }
    let target = LaunchTarget {
        directory: session.directory,
        session_id: id.into(),
        opencode: discovery.opencode.clone(),
        powershell: executable("pwsh")?,
    };
    let arguments = build_terminal_arguments(&target, mode, resume)?;
    let child = Command::new(executable("wt")?).args(arguments).spawn()?;
    if !resume {
        return Ok(format!(
            "Dispatched Windows Terminal new session launch request for {} (dispatcher PID {}). TUI readiness is not confirmed.",
            target.directory,
            child.id()
        ));
    }
    Ok(format!(
        "Dispatched Windows Terminal launch request for {id} (dispatcher PID {}). Session loading and TUI readiness are not confirmed.",
        child.id()
    ))
}
