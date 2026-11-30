import { beforeEach, expect, it, vi } from "vitest";
import { startMonitor, stopMonitor } from "./monitorApi";

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as Array<{ onmessage?: (message: unknown) => void }>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: ipc.invoke,
  Channel: class {
    onmessage?: (message: unknown) => void;
    constructor() {
      ipc.channels.push(this);
    }
  },
}));

beforeEach(() => {
  ipc.invoke.mockReset().mockResolvedValue(29);
  ipc.channels.length = 0;
});

it("uses the monitor IPC channel contract and ignores malformed updates", async () => {
  const onUpdate = vi.fn();
  const endpoints = [{ url: "http://127.0.0.1:4096", password: "one-use" }];
  await expect(startMonitor(endpoints, onUpdate)).resolves.toBe(29);
  expect(ipc.invoke).toHaveBeenCalledWith("monitor_start", {
    endpoints,
    onUpdate: expect.anything(),
  });
  const channel = ipc.channels[0];
  if (!channel) throw new Error("Monitor channel was not created");
  channel.onmessage?.({ invalid: true });
  expect(onUpdate).not.toHaveBeenCalled();
  const session = {
    id: "ses_shells",
    parentId: null,
    title: "Shells",
    directory: "Q:/shells",
    projectId: "shells",
    worktree: null,
    agent: null,
    model: null,
    provider: null,
    status: "idle",
    outcome: null,
    updatedAt: 1,
    tool: null,
    activity: null,
    delegated: false,
    canOpen: false,
  };
  channel.onmessage?.({
    instance: { id: "local", label: "Loopback", state: "online", updatedAt: 1 },
    sessions: [session],
  });
  expect(onUpdate).toHaveBeenCalledWith({
    instance: { id: "local", label: "Loopback", state: "online", updatedAt: 1 },
    sessions: [{ ...session, shells: [] }],
  });
});

it("stops only the requested subscription", async () => {
  await stopMonitor(42);
  expect(ipc.invoke).toHaveBeenCalledWith("monitor_stop", { subscriptionId: 42 });
});
