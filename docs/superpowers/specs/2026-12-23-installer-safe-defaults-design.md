# Installer Safe Defaults Design

## Goal

Make the visible Windows installer default to preserving an existing installation and not creating a desktop shortcut, while leaving both choices available to the user.

## Current behavior

The project builds the Tauri 2.12.1 NSIS installer. The bundled Tauri template selects the first radio option on first entry to the reinstall page. For an upgrade, that first option is “Uninstall before installing”; for a same-version reinstall, the first option is “Add/Reinstall”. The finish page's “Create desktop shortcut” checkbox is checked by default. Tauri has no `tauri.conf.json` option for the reinstall radio default.

## Behavior

- On an upgrade or allowed downgrade, default to “Do not uninstall”; on a same-version reinstall, default to “Add/Reinstall”. If the user returns to the page after making a choice, retain that choice. Existing downgrade restrictions remain unchanged.
- Keep the “Create desktop shortcut” checkbox visible but unchecked by default; the user may still opt in.
- Apply these defaults to the interactive installer. Silent/passive install behavior remains unchanged; Tauri currently creates a desktop shortcut in those modes because the finish page is skipped.
- Do not change install paths, Start Menu shortcuts, uninstall behavior after explicit user choice, app data, or session data.
- Legacy WiX migration remains an exception: Tauri's current template always removes the old WiX install before migrating it.

## Implementation approach

Use the documented `installerHooks` file for `MUI_FINISHPAGE_SHOWREADME_NOTCHECKED`. A project-owned copy of the Tauri `tauri-v2.12.1` NSIS template is needed for the reinstall radio because there is no config option or hook at that point. Change only its initial radio selection logic: first option for same-version repair, second option for upgrades and allowed downgrades, while preserving the stored selection when the page is revisited. Preserve upstream attribution and license notices in the vendored template.

The template copy is tied to Tauri CLI 2.12.1. When updating Tauri CLI, compare the upstream template and reapply/review the radio-default change before releasing. The desktop shortcut macro remains independent of the copied template logic.

## Validation

- Verify the template source and configuration select the safe default for both same-version reinstall and upgrade while preserving a user's subsequent selection.
- Build the Windows x64 NSIS installer with the release workflow command and run release asset/checksum validation.
- Confirm the generated installer builds; no live application installation or uninstall is performed during validation.

## Trade-off

The template copy avoids changing Tauri or its upstream package but requires checking for upstream NSIS template changes when Tauri CLI is upgraded. Legacy WiX migration still uninstalls the old WiX installation, and silent/passive installation behavior is unchanged.
