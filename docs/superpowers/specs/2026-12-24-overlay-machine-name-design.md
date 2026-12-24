# Overlay Machine Name Design

## Goal

Identify which host owns a desktop overlay when it appears over a remote desktop, while keeping the machine-name display user-controllable.

## Behavior

- The Chinese floating-window title is `{host machine name} · Agent 会话`; English uses `{host machine name} · Agent sessions`.
- The machine name comes from the Windows host running this app (`COMPUTERNAME`), not the active RDP target. If unavailable, omit the machine-name portion rather than showing an empty placeholder.
- Replace the current active-session count in the overlay title; keep session counts and status information elsewhere unchanged.
- Add a **显示机器名 / Show machine name** checkbox to the existing overlay settings popover. It is checked by default for fresh and existing settings files, and the choice persists. Turning it off leaves only the localized `Agent 会话 / Agent sessions` title.
- Do not change the main navigation label or Live Monitor.

## Data flow

The Rust overlay snapshot includes the local host machine name and sends it through the existing snapshot IPC/event. The overlay settings preference is stored with the existing overlay appearance preferences. The React overlay formats the title using the selected locale and only displays the host name when the persisted setting is enabled and a name is available.

## Validation

- Rust tests verify the default is enabled, legacy saved settings without the new field still load as enabled without losing opacity/color, and a saved false value survives reload.
- Frontend tests verify the title uses the host name when enabled, omits it when disabled, and the settings checkbox defaults on and persists changes.
- Run full frontend tests/lint/typecheck, full Rust tests/Clippy, then build and launch an isolated Windows test executable.

## Scope boundary

The title identifies the machine running the overlay. It does not attempt to discover which remote desktop or RDP target is currently underneath the floating window.
