use crate::{
    active_overlay::OverlaySnapshot,
    active_overlay_preferences::{OverlayBounds, OverlayPreferences},
};
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, window::Color,
};

pub(crate) const LABEL: &str = "active-overlay";
const WIDTH: f64 = 350.0;
const MAX_VISIBLE_ROWS: usize = 6;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Selection<'a> {
    instance_id: &'a str,
    session_id: &'a str,
}

fn height(rows: usize) -> f64 {
    if rows == 0 {
        90.0
    } else {
        51.0 + 60.0 * rows.min(MAX_VISIBLE_ROWS) as f64
    }
}

pub(crate) fn show(app: &AppHandle, snapshot: &OverlaySnapshot) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.show();
    }
    let preferences = app.state::<OverlayPreferences>();
    let saved = preferences.bounds().ok().flatten();
    let manual = saved.filter(|bounds| bounds.manual_size);
    preferences.reset_runtime_size(manual.is_some());
    let build = |transparent| {
        let builder = WebviewWindowBuilder::new(
            app,
            LABEL,
            WebviewUrl::App("index.html?view=active-overlay".into()),
        )
        .title("OpenCode Active Sessions")
        .inner_size(
            manual.map_or(WIDTH, |bounds| bounds.width),
            manual.map_or_else(|| height(snapshot.rows.len()), |bounds| bounds.height),
        )
        .min_inner_size(240.0, 70.0)
        .max_inner_size(2000.0, 1600.0)
        .always_on_top(true)
        .skip_taskbar(true)
        .decorations(false)
        .shadow(false)
        .resizable(true)
        .focused(false)
        .visible(false)
        .transparent(transparent);
        if transparent {
            builder.background_color(Color(0, 0, 0, 0)).build()
        } else {
            builder.build()
        }
    };
    let window = build(true).or_else(|_| build(false))?;
    fit_to_work_area(&window, snapshot.rows.len(), true, saved);
    window.show()
}

pub(crate) fn close(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.close()?;
    }
    Ok(())
}

pub(crate) fn publish(app: &AppHandle, snapshot: &OverlaySnapshot) {
    if let Some(window) = app.get_webview_window(LABEL) {
        if !app
            .state::<OverlayPreferences>()
            .manual_resize
            .load(Ordering::Relaxed)
        {
            fit_to_work_area(&window, snapshot.rows.len(), false, None);
        }
        let _ = app.emit_to(LABEL, "active-overlay:update", snapshot);
    }
}

pub(crate) fn remember(window: &Window) {
    let (Ok(position), Ok(size), Ok(scale)) = (
        window.outer_position(),
        window.inner_size(),
        window.scale_factor(),
    ) else {
        return;
    };
    let preferences = window.state::<OverlayPreferences>();
    preferences.observe_resize(size.width, size.height);
    let size = size.to_logical::<f64>(scale);
    let _ = preferences.remember(OverlayBounds {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        manual_size: preferences.manual_resize.load(Ordering::Relaxed),
    });
}

pub(crate) fn select(app: &AppHandle, instance_id: &str, session_id: &str) -> tauri::Result<()> {
    if let Some(main) = app.get_webview_window("main") {
        main.unminimize()?;
        main.show()?;
        main.set_focus()?;
        app.emit_to(
            "main",
            "active-overlay:select",
            Selection {
                instance_id,
                session_id,
            },
        )?;
    }
    Ok(())
}

fn fit_to_work_area(
    window: &WebviewWindow,
    rows: usize,
    initial: bool,
    saved: Option<OverlayBounds>,
) {
    let restore_monitor = saved.and_then(|bounds| {
        window
            .available_monitors()
            .ok()?
            .into_iter()
            .find(|monitor| {
                let area = monitor.work_area();
                (area.position.x..area.position.x.saturating_add(area.size.width as i32))
                    .contains(&bounds.x)
                    && (area.position.y..area.position.y.saturating_add(area.size.height as i32))
                        .contains(&bounds.y)
            })
    });
    let restore_position = restore_monitor.is_some();
    let monitor = if initial {
        restore_monitor.or_else(|| window.primary_monitor().ok().flatten())
    } else {
        window.current_monitor().ok().flatten()
    };
    let Some(monitor) = monitor else { return };
    let area = monitor.work_area();
    let manual = saved.filter(|bounds| bounds.manual_size);
    let mut size = LogicalSize::new(
        manual.map_or(WIDTH, |bounds| bounds.width),
        manual.map_or_else(|| height(rows), |bounds| bounds.height),
    )
    .to_physical::<u32>(monitor.scale_factor());
    size.width = size.width.min(area.size.width);
    size.height = size.height.min(area.size.height);
    let resized = window.inner_size().is_ok_and(|current| current != size);
    window
        .state::<OverlayPreferences>()
        .expect_auto_size(size.width, size.height);
    if resized {
        let _ = window.set_size(size);
    }
    if !initial && !resized {
        return;
    }
    let max_x = area.position.x + area.size.width.saturating_sub(size.width) as i32;
    let max_y = area.position.y + area.size.height.saturating_sub(size.height) as i32;
    let position = if let Some(bounds) = saved.filter(|_| restore_position) {
        PhysicalPosition::new(
            bounds.x.clamp(area.position.x, max_x),
            bounds.y.clamp(area.position.y, max_y),
        )
    } else if initial {
        let margin = (16.0 * monitor.scale_factor()) as i32;
        PhysicalPosition::new(
            (max_x - margin).max(area.position.x),
            (max_y - margin).max(area.position.y),
        )
    } else if let Ok(position) = window.outer_position() {
        PhysicalPosition::new(
            position.x.clamp(area.position.x, max_x),
            position.y.clamp(area.position.y, max_y),
        )
    } else {
        return;
    };
    let _ = window.set_position(position);
}
