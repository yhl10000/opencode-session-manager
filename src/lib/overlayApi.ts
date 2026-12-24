import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { z } from "zod";

const activeOverlayRowSchema = z.object({
  instanceId: z.string(),
  sessionId: z.string(),
  title: z.string(),
  worktree: z.string(),
  status: z.enum(["running", "retry", "completed", "failed", "interrupted", "stopped", "unknown"]),
  shellRunning: z.boolean(),
  activeChildren: z.number().int().nonnegative(),
  tool: z.string().nullable().default(null),
  removable: z.boolean().default(false),
});

export const activeOverlaySnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  machineName: z.string(),
  rows: z.array(activeOverlayRowSchema),
  onlineInstances: z.number().int().nonnegative(),
  connectingInstances: z.number().int().nonnegative(),
  unavailableInstances: z.number().int().nonnegative(),
});

export const activeOverlaySelectionSchema = z.object({
  instanceId: z.string(),
  sessionId: z.string(),
});

export const activeOverlayAppearanceSchema = z.object({
  opacity: z.number().int().min(40).max(100),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable(),
  showMachineName: z.boolean(),
});

export type ActiveOverlayRow = z.input<typeof activeOverlayRowSchema>;
export type ActiveOverlaySnapshot = z.input<typeof activeOverlaySnapshotSchema>;
export type ActiveOverlaySelection = z.infer<typeof activeOverlaySelectionSchema>;
export type ActiveOverlayAppearance = z.infer<typeof activeOverlayAppearanceSchema>;

export async function setActiveOverlay(enabled: boolean): Promise<void> {
  await invoke<void>("set_active_overlay", { enabled });
}

export async function getActiveOverlaySnapshot(): Promise<ActiveOverlaySnapshot> {
  return activeOverlaySnapshotSchema.parse(await invoke<unknown>("active_overlay_snapshot", {}));
}

export async function closeActiveOverlay(): Promise<void> {
  await invoke<void>("active_overlay_close", {});
}

export async function selectActiveOverlaySession(
  instanceId: string,
  sessionId: string,
): Promise<void> {
  await invoke<void>("active_overlay_select", { instanceId, sessionId });
}

export async function dismissActiveOverlaySession(
  instanceId: string,
  sessionId: string,
): Promise<void> {
  await invoke<void>("active_overlay_dismiss", { instanceId, sessionId });
}

export async function getActiveOverlayAppearance(): Promise<ActiveOverlayAppearance> {
  return activeOverlayAppearanceSchema.parse(
    await invoke<unknown>("active_overlay_appearance", {}),
  );
}

export async function setActiveOverlayAppearance(
  appearance: ActiveOverlayAppearance,
): Promise<void> {
  await invoke<void>("set_active_overlay_appearance", { appearance });
}

export async function beginActiveOverlayResize(): Promise<void> {
  await invoke<void>("active_overlay_begin_resize", {});
}

export function listenActiveOverlayUpdate(
  onSnapshot: (snapshot: ActiveOverlaySnapshot) => void,
): Promise<UnlistenFn> {
  return listen<unknown>("active-overlay:update", (event) => {
    const parsed = activeOverlaySnapshotSchema.safeParse(event.payload);
    if (parsed.success) onSnapshot(parsed.data);
  });
}

export function listenActiveOverlayClosed(onClosed: () => void): Promise<UnlistenFn> {
  return listen<unknown>("active-overlay:closed", () => onClosed());
}

export function listenActiveOverlaySelect(
  onSelect: (selection: ActiveOverlaySelection) => void,
): Promise<UnlistenFn> {
  return listen<unknown>("active-overlay:select", (event) => {
    const parsed = activeOverlaySelectionSchema.safeParse(event.payload);
    if (parsed.success) onSelect(parsed.data);
  });
}

export function listenActiveOverlayAppearance(
  onAppearance: (appearance: ActiveOverlayAppearance) => void,
): Promise<UnlistenFn> {
  return listen<unknown>("active-overlay:appearance", (event) => {
    const parsed = activeOverlayAppearanceSchema.safeParse(event.payload);
    if (parsed.success) onAppearance(parsed.data);
  });
}
