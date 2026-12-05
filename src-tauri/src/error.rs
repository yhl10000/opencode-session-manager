#[derive(Debug, thiserror::Error)]
pub enum BackendError {
    #[error("Cannot read OpenCode database (unsupported schema or unavailable file): {0}")]
    Database(#[from] rusqlite::Error),
    #[error("Cannot execute native command: {0}")]
    Io(#[from] std::io::Error),
    #[error("Required executable not found: {0}")]
    Executable(String),
    #[error(
        "Unsupported PowerShell executable path containing ';': {0}. Install PowerShell in a path without semicolons and update PATH before retrying."
    )]
    UnsupportedExecutablePath(std::path::PathBuf),
    #[error("OpenCode discovery failed: {0}")]
    Discovery(String),
    #[error("Session is not present in the OpenCode database: {0}")]
    MissingSession(String),
    #[error("Invalid session ID: {0}")]
    InvalidSession(String),
    #[error("Session directory does not exist: {0}")]
    MissingDirectory(String),
    #[error("Deletion refused: {0}")]
    Deletion(String),
    #[error("Session rename failed: {0}")]
    Rename(String),
    #[error("Session fork failed: {0}")]
    Fork(String),
    #[error(
        "Session fork failed: OpenCode did not confirm the fork; refresh the session list before retrying"
    )]
    ForkUnconfirmed,
    #[error("Application is closing; session mutations are no longer accepted")]
    ShuttingDown,
    #[error("Mutation state is unavailable. Restart the app.")]
    MutationUnavailable,
}

pub type Result<T> = std::result::Result<T, BackendError>;
