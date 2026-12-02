use crate::{
    active_overlay::OverlaySnapshot,
    active_overlay_preferences::{Appearance, OverlayPreferences},
    active_overlay_window,
    discovery::{BackendState, executable},
    dto::{Catalog, DeleteResult, ForkPoints, ForkResult, LaunchMode, SessionDetail},
    launcher,
    monitor_http::{EndpointInput, Monitor, Update},
    mutation::ExitDecision,
};
use std::{process::Command, sync::Arc};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent, Wry, ipc::Invoke};

#[tauri::command]
fn monitor_start(
    endpoints: Vec<EndpointInput>,
    on_update: tauri::ipc::Channel<Update>,
    monitor: State<'_, Monitor>,
    app: AppHandle,
) -> std::result::Result<u32, &'static str> {
    monitor.start(endpoints, on_update, app)
}

#[tauri::command]
fn monitor_stop(
    subscription_id: u32,
    monitor: State<'_, Monitor>,
) -> std::result::Result<(), &'static str> {
    monitor.stop(subscription_id)
}

#[tauri::command]
async fn set_active_overlay(
    enabled: bool,
    app: AppHandle,
    monitor: State<'_, Monitor>,
) -> std::result::Result<(), String> {
    if enabled {
        monitor.set_overlay_tracking(true)?;
        let snapshot = monitor.overlay_snapshot()?;
        active_overlay_window::show(&app, &snapshot).map_err(|error| {
            let _ = monitor.set_overlay_tracking(false);
            error.to_string()
        })
    } else {
        active_overlay_close(app).await
    }
}

#[tauri::command]
fn active_overlay_snapshot(
    monitor: State<'_, Monitor>,
) -> std::result::Result<OverlaySnapshot, &'static str> {
    monitor.overlay_snapshot()
}

#[tauri::command]
async fn active_overlay_close(app: AppHandle) -> std::result::Result<(), String> {
    active_overlay_window::close(&app).map_err(|error| error.to_string())
}

#[tauri::command]
async fn active_overlay_dismiss(
    instance_id: String,
    session_id: String,
    app: AppHandle,
    monitor: State<'_, Monitor>,
) -> std::result::Result<(), String> {
    let snapshot = monitor.dismiss_overlay_row(&instance_id, &session_id)?;
    active_overlay_window::publish(&app, &snapshot);
    Ok(())
}

#[tauri::command]
fn active_overlay_appearance(
    preferences: State<'_, OverlayPreferences>,
) -> std::result::Result<Appearance, &'static str> {
    preferences.appearance()
}

#[tauri::command]
async fn set_active_overlay_appearance(
    appearance: Appearance,
    preferences: State<'_, OverlayPreferences>,
    app: AppHandle,
) -> std::result::Result<(), String> {
    preferences.set_appearance(appearance.clone())?;
    if app
        .get_webview_window(active_overlay_window::LABEL)
        .is_some()
    {
        app.emit_to(
            active_overlay_window::LABEL,
            "active-overlay:appearance",
            appearance,
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn active_overlay_begin_resize(preferences: State<'_, OverlayPreferences>) {
    preferences
        .manual_resize
        .store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
async fn active_overlay_select(
    instance_id: String,
    session_id: String,
    app: AppHandle,
    monitor: State<'_, Monitor>,
) -> std::result::Result<(), String> {
    if !monitor
        .overlay_snapshot()?
        .rows
        .iter()
        .any(|row| row.instance_id == instance_id && row.session_id == session_id)
    {
        return Err("The session is no longer in the activity overlay".into());
    }
    active_overlay_window::select(&app, &instance_id, &session_id)
        .map_err(|error| error.to_string())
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

fn restrict_overlay(
    dispatch: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool {
    move |invoke| {
        if invoke.message.webview_ref().label() == active_overlay_window::LABEL
            && !matches!(
                invoke.message.command(),
                "active_overlay_snapshot"
                    | "active_overlay_close"
                    | "active_overlay_select"
                    | "active_overlay_dismiss"
                    | "active_overlay_appearance"
                    | "active_overlay_begin_resize"
            )
        {
            invoke
                .resolver
                .reject("Command unavailable in the activity overlay");
            return true;
        }
        dispatch(invoke)
    }
}

pub fn run() -> std::result::Result<(), tauri::Error> {
    let state = Arc::new(BackendState::default());
    let app = tauri::Builder::default()
        .manage(Arc::clone(&state))
        .manage(Monitor::default())
        .setup(|app| {
            let path = app
                .path()
                .app_config_dir()
                .ok()
                .map(|directory| directory.join("active-overlay.json"));
            app.manage(OverlayPreferences::load(path));
            Ok(())
        })
        .invoke_handler(restrict_overlay(tauri::generate_handler![
            monitor_start,
            monitor_stop,
            set_active_overlay,
            active_overlay_snapshot,
            active_overlay_close,
            active_overlay_dismiss,
            active_overlay_select,
            active_overlay_appearance,
            set_active_overlay_appearance,
            active_overlay_begin_resize,
            get_catalog,
            get_session_detail,
            get_fork_points,
            fork_session,
            launch_session,
            launch_new_session,
            open_directory,
            delete_sessions,
            rename_session
        ]))
        .on_window_event(|window, event| match (window.label(), event) {
            ("main", WindowEvent::CloseRequested { .. }) => {
                let _ = active_overlay_window::close(window.app_handle());
            }
            (active_overlay_window::LABEL, WindowEvent::CloseRequested { .. }) => {
                active_overlay_window::remember(window);
            }
            (active_overlay_window::LABEL, WindowEvent::Resized(size)) => {
                window
                    .state::<OverlayPreferences>()
                    .observe_resize(size.width, size.height);
            }
            (active_overlay_window::LABEL, WindowEvent::Destroyed) => {
                let _ = window.state::<Monitor>().set_overlay_tracking(false);
                let _ = window
                    .app_handle()
                    .emit_to("main", "active-overlay:closed", ());
            }
            _ => (),
        })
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
