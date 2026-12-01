#[cfg(any(feature = "desktop", test))]
mod active_overlay;
#[cfg(any(feature = "desktop", test))]
mod active_overlay_preferences;
#[cfg(feature = "desktop")]
mod active_overlay_window;
pub mod deletion;
#[cfg(feature = "desktop")]
pub mod desktop;
pub mod discovery;
pub mod dto;
pub mod error;
pub mod fork;
mod grouping;
pub mod launcher;
#[cfg(any(feature = "desktop", test))]
mod monitor;
#[cfg(feature = "desktop")]
mod monitor_http;
#[cfg(test)]
mod monitor_tests;
pub mod mutation;
pub mod open_directory;
mod preview;
pub mod rename;
mod rename_api;
mod rename_process;
pub mod repository;
