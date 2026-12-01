use crate::{
    discovery::{BackendState, executable},
    dto::{Catalog, DeleteResult, ForkPoints, ForkResult, LaunchMode, SessionDetail},
    launcher,
    monitor_http::{EndpointInput, Monitor, Update},
    mutation::ExitDecision,
};
use std::{process::Command, sync::Arc};
use tauri::State;

#[tauri::command]
fn monitor_start(
    endpoints: Vec<EndpointInput>,
    on_update: tauri::ipc::Channel<Update>,
    monitor: State<'_, Monitor>,
) -> std::result::Result<u32, &'static str> {
    monitor.start(endpoints, on_update)
}

#[tauri::command]
fn monitor_stop(
    subscription_id: u32,
    monitor: State<'_, Monitor>,
) -> std::result::Result<(), &'static str> {
    monitor.stop(subscription_id)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> crate::error::Result<T> + Send + 'static,
) -> std::result::Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_catalog(state: State<'_, Arc<BackendState>>) -> std::result::Result<Catalog, String> {
    let state = Arc::clone(state.inner());
    blocking(move || state.discovery()?.repository.catalog()).await
}

#[tauri::command]
async fn get_session_detail(
    session_id: String,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<SessionDetail, String> {
    let state = Arc::clone(state.inner());
    blocking(move || state.discovery()?.repository.detail(&session_id)).await
}

#[tauri::command]
async fn launch_session(
    session_id: String,
    mode: LaunchMode,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<String, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let discovery = state.discovery()?;
        launcher::launch(&discovery, &session_id, mode)
    })
    .await
}

#[tauri::command]
async fn launch_new_session(
    session_id: String,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<String, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let discovery = state.discovery()?;
        launcher::launch_new(&discovery, &session_id)
    })
    .await
}

#[tauri::command]
async fn open_directory(
    session_id: String,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<(), String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let session = state.discovery()?.repository.session(&session_id)?;
        let directory = crate::open_directory::explorer_directory(&session.directory)?;
        Command::new(executable("explorer")?)
            .arg(directory)
            .spawn()?;
        Ok(())
    })
    .await
}

pub fn run() -> std::result::Result<(), tauri::Error> {
    let state = Arc::new(BackendState::default());
    let app = tauri::Builder::default()
        .manage(Arc::clone(&state))
        .manage(Monitor::default())
        .invoke_handler(tauri::generate_handler![
            monitor_start,
            monitor_stop,
            get_catalog,
            get_session_detail,
            get_fork_points,
            fork_session,
            launch_session,
            launch_new_session,
            open_directory,
            delete_sessions,
            rename_session
        ])
        .build(tauri::generate_context!())?;
    app.run(move |handle, event| {
        if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
            match state.mutations.request_shutdown() {
                Ok(ExitDecision::Exit) => {}
                Ok(ExitDecision::Wait) => api.prevent_exit(),
                Ok(ExitDecision::Drain) => {
                    api.prevent_exit();
                    let state = Arc::clone(&state);
                    let handle = handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        match state.mutations.wait_drained() {
                            Ok(()) => handle.exit(code.unwrap_or(0)),
                            Err(error) => eprintln!("Cannot finish application shutdown: {error}"),
                        }
                    });
                }
                Err(error) => {
                    api.prevent_exit();
                    eprintln!("Cannot begin application shutdown: {error}");
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn delete_sessions(
    session_ids: Vec<String>,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<DeleteResult, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        state.mutations.execute(|| {
            let discovery = state.discovery()?;
            crate::deletion::delete(&discovery, &session_ids)
        })
    })
    .await
}

#[tauri::command]
async fn rename_session(
    session_id: String,
    title: String,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<Catalog, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        state.mutations.execute(|| {
            let discovery = state.discovery()?;
            crate::rename::rename(&discovery, &session_id, &title)
        })
    })
    .await
}

#[tauri::command]
async fn get_fork_points(
    session_id: String,
    before_seq: Option<i64>,
    query: String,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<ForkPoints, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        state
            .discovery()?
            .repository
            .fork_points(&session_id, before_seq, &query)
    })
    .await
}

#[tauri::command]
async fn fork_session(
    session_id: String,
    before_message_id: Option<String>,
    state: State<'_, Arc<BackendState>>,
) -> std::result::Result<ForkResult, String> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        state.mutations.execute(|| {
            let discovery = state.discovery()?;
            crate::fork::fork(&discovery, &session_id, before_message_id.as_deref())
        })
    })
    .await
}
