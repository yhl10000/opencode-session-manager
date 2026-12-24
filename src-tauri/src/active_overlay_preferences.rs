use serde::{Deserialize, Serialize};
#[cfg(feature = "desktop")]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::{fs, io::Read, path::PathBuf, sync::Mutex};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Appearance {
    pub opacity: u8,
    pub color: Option<String>,
    pub show_machine_name: bool,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            opacity: 84,
            color: None,
            show_machine_name: true,
        }
    }
}

impl Appearance {
    fn valid(&self) -> bool {
        (40..=100).contains(&self.opacity)
            && self.color.as_ref().is_none_or(|value| {
                value.strip_prefix('#').is_some_and(|hex| {
                    hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
            })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverlayBounds {
    pub x: i32,
    pub y: i32,
    pub width: f64,
    pub height: f64,
    pub manual_size: bool,
}

impl OverlayBounds {
    fn valid(self) -> bool {
        (240.0..=2000.0).contains(&self.width) && (70.0..=1600.0).contains(&self.height)
    }
}

#[derive(Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
struct SavedSettings {
    appearance: Appearance,
    bounds: Option<OverlayBounds>,
}

pub(crate) struct OverlayPreferences {
    path: Option<PathBuf>,
    saved: Mutex<SavedSettings>,
    #[cfg(feature = "desktop")]
    pub manual_resize: AtomicBool,
    #[cfg(feature = "desktop")]
    expected_size: AtomicU64,
}

impl OverlayPreferences {
    pub fn load(path: Option<PathBuf>) -> Self {
        let mut data: SavedSettings = path
            .as_ref()
            .and_then(|path| {
                let mut bytes = Vec::new();
                fs::File::open(path)
                    .ok()?
                    .take(4097)
                    .read_to_end(&mut bytes)
                    .ok()?;
                Some(bytes)
            })
            .filter(|bytes| bytes.len() <= 4096)
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if !data.appearance.valid() {
            data.appearance = Appearance::default();
        }
        data.bounds = data.bounds.filter(|bounds| bounds.valid());
        Self {
            path,
            saved: Mutex::new(data),
            #[cfg(feature = "desktop")]
            manual_resize: false.into(),
            #[cfg(feature = "desktop")]
            expected_size: 0.into(),
        }
    }

    pub fn appearance(&self) -> Result<Appearance, &'static str> {
        self.saved
            .lock()
            .map(|settings| settings.appearance.clone())
            .map_err(|_| "Cannot access overlay settings")
    }

    pub fn bounds(&self) -> Result<Option<OverlayBounds>, &'static str> {
        self.saved
            .lock()
            .map(|settings| settings.bounds)
            .map_err(|_| "Cannot access overlay settings")
    }

    pub fn set_appearance(&self, appearance: Appearance) -> Result<(), &'static str> {
        if !appearance.valid() {
            return Err("Invalid overlay appearance");
        }
        self.update(|settings| settings.appearance = appearance)
    }

    pub fn remember(&self, bounds: OverlayBounds) -> Result<(), &'static str> {
        if !bounds.valid() {
            return Err("Invalid overlay window bounds");
        }
        self.update(|settings| settings.bounds = Some(bounds))
    }

    #[cfg(feature = "desktop")]
    pub fn reset_runtime_size(&self, manual: bool) {
        self.expected_size.store(0, Ordering::Relaxed);
        self.manual_resize.store(manual, Ordering::Relaxed);
    }

    #[cfg(feature = "desktop")]
    pub fn expect_auto_size(&self, width: u32, height: u32) {
        self.expected_size.store(
            (u64::from(width) << 32) | u64::from(height),
            Ordering::Relaxed,
        );
    }

    #[cfg(feature = "desktop")]
    pub fn observe_resize(&self, width: u32, height: u32) {
        let expected = self.expected_size.load(Ordering::Relaxed);
        if expected != 0
            && width > 0
            && height > 0
            && (width.abs_diff((expected >> 32) as u32) > 2 || height.abs_diff(expected as u32) > 2)
        {
            self.manual_resize.store(true, Ordering::Relaxed);
        }
    }

    fn update(&self, change: impl FnOnce(&mut SavedSettings)) -> Result<(), &'static str> {
        let mut current = self
            .saved
            .lock()
            .map_err(|_| "Cannot access overlay settings")?;
        let mut next = current.clone();
        change(&mut next);
        if next == *current {
            return Ok(());
        }
        let path = self
            .path
            .as_ref()
            .ok_or("Cannot locate overlay settings directory")?;
        let directory = path
            .parent()
            .ok_or("Cannot locate overlay settings directory")?;
        fs::create_dir_all(directory).map_err(|_| "Cannot create overlay settings directory")?;
        let bytes = serde_json::to_vec(&next).map_err(|_| "Cannot encode overlay settings")?;
        let pending = path.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&pending, bytes).map_err(|_| "Cannot write overlay settings")?;
        if fs::rename(&pending, path).is_err() {
            let _ = fs::remove_file(pending);
            return Err("Cannot replace overlay settings");
        }
        *current = next;
        Ok(())
    }
}
