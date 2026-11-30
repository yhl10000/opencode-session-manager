import { Channel, invoke } from "@tauri-apps/api/core";
import { z } from "zod";

const instanceSchema = z.object({
  id: z.string(),
  label: z.string(),
  state: z.enum(["connecting", "online", "disconnected", "unauthorized", "unsupported"]),
  updatedAt: z.number().finite().nullable(),
});
const shellSchema = z.object({
  id: z.string(),
  command: z.string(),
  status: z.enum(["running", "exited", "timeout", "killed", "unknown"]),
  exitCode: z.number().int().nullable(),
});
const sessionSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  title: z.string(),
  directory: z.string(),
  projectId: z.string().nullable(),
  worktree: z.string().nullable(),
  agent: z.string().nullable(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  status: z.enum(["busy", "retry", "idle", "running", "unknown"]),
  outcome: z.enum(["succeeded", "failed", "interrupted"]).nullable(),
  updatedAt: z.number().finite().nullable(),
  tool: z.string().nullable(),
  activity: z.string().nullable(),
  delegated: z.boolean(),
  canOpen: z.boolean(),
  shells: z.array(shellSchema).default([]),
});
export const monitorUpdateSchema = z.object({
  instance: instanceSchema,
  sessions: z.array(sessionSchema),
});
export type ShellSnapshot = z.infer<typeof shellSchema>;
export type MonitorUpdate = z.input<typeof monitorUpdateSchema>;
export type MonitorEndpoint = { readonly url: string; readonly password?: string };

export async function startMonitor(
  endpoints: readonly MonitorEndpoint[],
  onUpdate: (update: MonitorUpdate) => void,
): Promise<number> {
  const channel = new Channel<unknown>();
  channel.onmessage = (update) => {
    const parsed = monitorUpdateSchema.safeParse(update);
    if (parsed.success) onUpdate(parsed.data);
  };
  return invoke<number>("monitor_start", { endpoints, onUpdate: channel });
}

export function stopMonitor(subscriptionId: number): Promise<void> {
  return invoke<void>("monitor_stop", { subscriptionId });
}
