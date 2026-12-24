import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { MonitorUpdate } from "./lib/monitorApi";
import type {
  ActiveOverlayAppearance,
  ActiveOverlaySelection,
  ActiveOverlaySnapshot,
} from "./lib/overlayApi";
import { catalog } from "./test/fixtures";

const tauriWindow = vi.hoisted(() => ({
  startResizeDragging: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ startResizeDragging: tauriWindow.startResizeDragging }),
}));

const monitor = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("./lib/monitorApi", () => ({
  startMonitor: monitor.start,
  stopMonitor: monitor.stop,
}));

const overlay = vi.hoisted(() => ({
  setEnabled: vi.fn(),
  getSnapshot: vi.fn(),
  close: vi.fn(),
  select: vi.fn(),
  dismiss: vi.fn(),
  getAppearance: vi.fn(),
  setAppearance: vi.fn(),
  beginResize: vi.fn(),
  updateListeners: [] as Array<(snapshot: ActiveOverlaySnapshot) => void>,
  closedListeners: [] as Array<() => void>,
  selectListeners: [] as Array<(selection: ActiveOverlaySelection) => void>,
  appearanceListeners: [] as Array<(appearance: ActiveOverlayAppearance) => void>,
}));
vi.mock("./lib/overlayApi", () => ({
  setActiveOverlay: overlay.setEnabled,
  getActiveOverlaySnapshot: overlay.getSnapshot,
  closeActiveOverlay: overlay.close,
  selectActiveOverlaySession: overlay.select,
  dismissActiveOverlaySession: overlay.dismiss,
  getActiveOverlayAppearance: overlay.getAppearance,
  setActiveOverlayAppearance: overlay.setAppearance,
  beginActiveOverlayResize: overlay.beginResize,
  listenActiveOverlayUpdate: vi.fn(async (cb: (snapshot: ActiveOverlaySnapshot) => void) => {
    overlay.updateListeners.push(cb);
    return () => {
      const idx = overlay.updateListeners.indexOf(cb);
      if (idx >= 0) overlay.updateListeners.splice(idx, 1);
    };
  }),
  listenActiveOverlayClosed: vi.fn(async (cb: () => void) => {
    overlay.closedListeners.push(cb);
    return () => {
      const idx = overlay.closedListeners.indexOf(cb);
      if (idx >= 0) overlay.closedListeners.splice(idx, 1);
    };
  }),
  listenActiveOverlaySelect: vi.fn(async (cb: (selection: ActiveOverlaySelection) => void) => {
    overlay.selectListeners.push(cb);
    return () => {
      const idx = overlay.selectListeners.indexOf(cb);
      if (idx >= 0) overlay.selectListeners.splice(idx, 1);
    };
  }),
  listenActiveOverlayAppearance: vi.fn(
    async (cb: (appearance: ActiveOverlayAppearance) => void) => {
      overlay.appearanceListeners.push(cb);
      return () => {
        const idx = overlay.appearanceListeners.indexOf(cb);
        if (idx >= 0) overlay.appearanceListeners.splice(idx, 1);
      };
    },
  ),
}));

const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  monitor.start.mockReset().mockResolvedValue(17);
  monitor.stop.mockReset().mockResolvedValue(undefined);
  overlay.setEnabled.mockReset().mockResolvedValue(undefined);
  overlay.getSnapshot.mockReset().mockResolvedValue({
    revision: 1,
    machineName: "HOST-01",
    rows: [],
    onlineInstances: 1,
    connectingInstances: 0,
    unavailableInstances: 0,
  });
  overlay.close.mockReset().mockResolvedValue(undefined);
  overlay.select.mockReset().mockResolvedValue(undefined);
  overlay.dismiss.mockReset().mockResolvedValue(undefined);
  overlay.getAppearance.mockReset().mockResolvedValue({
    opacity: 84,
    color: null,
    showMachineName: true,
  });
  overlay.setAppearance.mockReset().mockResolvedValue(undefined);
  overlay.beginResize.mockReset().mockResolvedValue(undefined);
  tauriWindow.startResizeDragging.mockReset().mockResolvedValue(undefined);
  overlay.updateListeners.length = 0;
  overlay.closedListeners.length = 0;
  overlay.selectListeners.length = 0;
  overlay.appearanceListeners.length = 0;
  invoke.mockReset().mockImplementation(async (command) => {
    if (command === "get_catalog") return catalog;
    return undefined;
  });
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: { invoke: (command: string, args: Record<string, unknown>) => invoke(command, args) },
  });
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.documentElement.classList.remove("overlay-mode");
});

it("defaults overlay toggle off, keeps monitor subscription across tabs while open, and syncs close/select events", async () => {
  const user = userEvent.setup();
  render(<App />);
  const toggle = await screen.findByRole("button", { name: "Desktop overlay" });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(monitor.start).not.toHaveBeenCalled();

  await user.click(toggle);
  await waitFor(() => expect(overlay.setEnabled).toHaveBeenCalledWith(true));
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(1));

  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  await act(async () =>
    onUpdate({
      instance: { id: "inst-1", label: "Local", state: "online", updatedAt: 1000 },
      sessions: [
        {
          id: "ses_live_1",
          parentId: null,
          title: "Overlay target session",
          directory: "Q:/repo/app",
          projectId: "app",
          worktree: "Q:/repo/app",
          agent: "Luna",
          model: "nova",
          provider: "local",
          status: "busy",
          outcome: null,
          updatedAt: 1000,
          tool: "bash",
          activity: "toolRunning",
          delegated: false,
          canOpen: false,
          shells: [],
        },
      ],
    }),
  );

  await user.click(screen.getByRole("button", { name: "Live Monitor" }));
  await user.click(screen.getByRole("button", { name: "Sessions" }));
  expect(monitor.start).toHaveBeenCalledTimes(1);
  expect(monitor.stop).not.toHaveBeenCalled();

  await act(async () => {
    for (const cb of overlay.selectListeners) cb({ instanceId: "inst-1", sessionId: "ses_live_1" });
  });
  const details = await screen.findByRole("region", { name: "Live session details" });
  expect(within(details).getByText("ses_live_1")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Sessions" }));
  await act(async () => {
    for (const cb of overlay.closedListeners) cb();
  });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await waitFor(() => expect(monitor.stop).toHaveBeenCalledWith(17));
});

it("renders dedicated overlay route without catalog/monitor_start, guards revisions, and forwards select/close", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  overlay.getSnapshot.mockResolvedValue({
    revision: 2,
    machineName: "HOST-01",
    rows: [
      {
        instanceId: "inst-1",
        sessionId: "ses_root_1",
        title: "Build release",
        worktree: "Q:/repos/my-project",
        status: "running",
        shellRunning: true,
        activeChildren: 2,
      },
      {
        instanceId: "inst-1",
        sessionId: "ses_root_2",
        title: "Retry deploy",
        worktree: "",
        status: "retry",
        shellRunning: false,
        activeChildren: 0,
      },
    ],
    onlineInstances: 1,
    connectingInstances: 0,
    unavailableInstances: 0,
  });

  const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByText("Build release")).toBeInTheDocument();
  expect(screen.getByText("Shell running")).toBeInTheDocument();
  expect(screen.getByText("+2 sub")).toBeInTheDocument();
  expect(screen.getByText("my-project")).toBeInTheDocument();
  expect(screen.queryByText("Q:/repos/my-project")).not.toBeInTheDocument();
  expect(screen.getByText("Retry deploy")).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
  expect(monitor.start).not.toHaveBeenCalled();

  await act(async () => {
    for (const cb of overlay.updateListeners) {
      cb({
        revision: 1,
        machineName: "HOST-01",
        rows: [],
        onlineInstances: 0,
        connectingInstances: 0,
        unavailableInstances: 1,
      });
    }
  });
  expect(screen.getByText("Build release")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /Build release/ }));
  expect(overlay.select).toHaveBeenCalledWith("inst-1", "ses_root_1");

  await user.click(screen.getByRole("button", { name: "Close desktop overlay" }));
  expect(overlay.close).toHaveBeenCalledOnce();
});

it("shows the machine name in the title and keeps the title draggable", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  render(<App />);
  const title = screen.getByText("Agent sessions", { exact: true });
  const machineName = await screen.findByText("HOST-01", { exact: true });
  for (const element of [title, machineName]) {
    expect(element.closest("[data-tauri-drag-region]")).toHaveAttribute(
      "data-tauri-drag-region",
      "deep",
    );
  }
  expect(screen.getByRole("button", { name: "Close desktop overlay" })).toHaveAttribute(
    "data-tauri-drag-region",
    "false",
  );
});

it("defaults machine name display on and persists changes from overlay settings", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Overlay appearance settings" }));

  const machineName = screen.getByRole("checkbox", { name: "Show machine name" });
  expect(machineName).toBeChecked();
  await user.click(machineName);

  await waitFor(() =>
    expect(overlay.setAppearance).toHaveBeenLastCalledWith({
      opacity: 84,
      color: null,
      showMachineName: false,
    }),
  );
});

it("adjusts overlay opacity/color settings while closed with debounced persistence", async () => {
  const user = userEvent.setup();
  overlay.getAppearance.mockResolvedValue({ opacity: 84, color: null, showMachineName: true });
  render(<App />);
  const gear = await screen.findByRole("button", { name: "Overlay appearance settings" });
  await user.click(gear);

  const slider = screen.getByRole("slider", { name: "Background opacity" });
  expect(slider).toHaveValue("84");
  fireEvent.change(slider, { target: { value: "60" } });
  fireEvent.change(slider, { target: { value: "72" } });
  await waitFor(() =>
    expect(overlay.setAppearance).toHaveBeenCalledWith({
      opacity: 72,
      color: null,
      showMachineName: true,
    }),
  );
  expect(overlay.setAppearance).toHaveBeenCalledTimes(1);

  const colorInput = screen.getByLabelText("Background color");
  fireEvent.change(colorInput, { target: { value: "#123456" } });
  await waitFor(() =>
    expect(overlay.setAppearance).toHaveBeenLastCalledWith({
      opacity: 72,
      color: "#123456",
      showMachineName: true,
    }),
  );

  await user.click(screen.getByRole("button", { name: "Follow theme" }));
  await waitFor(() =>
    expect(overlay.setAppearance).toHaveBeenLastCalledWith({
      opacity: 72,
      color: null,
      showMachineName: true,
    }),
  );
  expect(monitor.start).not.toHaveBeenCalled();
});

it("applies live overlay appearance background CSS and starts SouthEast resize dragging", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  overlay.getAppearance.mockResolvedValue({
    opacity: 70,
    color: "#102030",
    showMachineName: true,
  });
  render(<App />);
  const shell = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(".overlay-shell");
    expect(el).not.toBeNull();
    expect(el?.style.getPropertyValue("--overlay-bg")).toBe("rgba(16, 32, 48, 0.7)");
    return el;
  });
  expect(shell).not.toBeNull();

  await act(async () => {
    for (const cb of overlay.appearanceListeners)
      cb({ opacity: 50, color: null, showMachineName: true });
  });
  expect(shell?.style.getPropertyValue("--overlay-bg")).toBe(
    "color-mix(in srgb, var(--panel) 50%, transparent)",
  );

  const grip = screen.getByRole("button", { name: "Resize desktop overlay" });
  fireEvent.pointerDown(grip, { button: 0 });
  await waitFor(() => expect(overlay.beginResize).toHaveBeenCalledOnce());
  await waitFor(() => expect(tauriWindow.startResizeDragging).toHaveBeenCalledWith("SouthEast"));
});

it("picks readable light or dark overlay text contrast for custom grey and purple backgrounds", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  overlay.getAppearance.mockResolvedValue({
    opacity: 80,
    color: "#909090",
    showMachineName: true,
  });
  render(<App />);
  const shell = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(".overlay-shell");
    expect(el?.style.getPropertyValue("--overlay-fg")).toBe("#11161c");
    return el;
  });
  expect(shell?.style.getPropertyValue("--overlay-fg-muted")).toContain("17, 22, 28");

  await act(async () => {
    for (const cb of overlay.appearanceListeners)
      cb({ opacity: 80, color: "#3b1d5e", showMachineName: true });
  });
  expect(shell?.style.getPropertyValue("--overlay-fg")).toBe("#f5f7fa");
  expect(shell?.style.getPropertyValue("--overlay-fg-muted")).toContain("245, 247, 250");

  await act(async () => {
    for (const cb of overlay.appearanceListeners)
      cb({ opacity: 84, color: null, showMachineName: true });
  });
  expect(shell?.style.getPropertyValue("--overlay-fg")).toBe("var(--text)");
});

it("shows the active tool badge in overlay rows and clears it when removed", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  overlay.getSnapshot.mockResolvedValue({
    revision: 1,
    machineName: "HOST-01",
    rows: [
      {
        instanceId: "inst-1",
        sessionId: "ses_tool_1",
        title: "Run task",
        worktree: "Q:/repos/app",
        status: "running",
        shellRunning: false,
        activeChildren: 0,
        tool: "execute",
      },
    ],
    onlineInstances: 1,
    connectingInstances: 0,
    unavailableInstances: 0,
  });

  render(<App />);
  const row = await screen.findByRole("button", { name: /Run task/ });
  expect(within(row).getByText("execute")).toBeInTheDocument();

  await act(async () => {
    for (const cb of overlay.updateListeners) {
      cb({
        revision: 2,
        machineName: "HOST-01",
        rows: [
          {
            instanceId: "inst-1",
            sessionId: "ses_tool_1",
            title: "Run task",
            worktree: "Q:/repos/app",
            status: "running",
            shellRunning: false,
            activeChildren: 0,
            tool: null,
          },
        ],
        onlineInstances: 1,
        connectingInstances: 0,
        unavailableInstances: 0,
      });
    }
  });
  expect(within(row).queryByText("execute")).not.toBeInTheDocument();
});

it("shows remove only for removable ended rows, hides it on reactivation, and omits the active count", async () => {
  window.history.replaceState(null, "", "/?view=active-overlay");
  overlay.getSnapshot.mockResolvedValue({
    revision: 1,
    machineName: "HOST-01",
    rows: [
      {
        instanceId: "inst-1",
        sessionId: "ses_cycle",
        title: "Long task",
        worktree: "Q:/repos/app",
        status: "running",
        shellRunning: false,
        activeChildren: 0,
        tool: null,
        removable: false,
      },
      {
        instanceId: "inst-2",
        sessionId: "ses_unknown",
        title: "Disconnected task",
        worktree: "",
        status: "unknown",
        shellRunning: false,
        activeChildren: 0,
        tool: null,
        removable: false,
      },
    ],
    onlineInstances: 1,
    connectingInstances: 0,
    unavailableInstances: 1,
  });

  const user = userEvent.setup();
  render(<App />);
  const initialLiveList = await screen.findByRole("list", { name: "Live sessions" });
  expect(within(initialLiveList).getByText("Long task")).toBeInTheDocument();
  expect(within(initialLiveList).getByText("Disconnected task")).toBeInTheDocument();
  expect(screen.getByText("HOST-01")).toBeInTheDocument();
  expect(screen.queryByText("1 active")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /Completed/ })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Remove Long task from overlay" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Remove Disconnected task from overlay" }),
  ).not.toBeInTheDocument();

  await act(async () => {
    for (const cb of overlay.updateListeners) {
      cb({
        revision: 2,
        machineName: "HOST-01",
        rows: [
          {
            instanceId: "inst-1",
            sessionId: "ses_cycle",
            title: "Long task",
            worktree: "Q:/repos/app",
            status: "completed",
            shellRunning: false,
            activeChildren: 0,
            tool: null,
            removable: true,
          },
        ],
        onlineInstances: 1,
        connectingInstances: 0,
        unavailableInstances: 0,
      });
    }
  });
  expect(screen.queryByText("0 active")).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Live sessions" })).not.toBeInTheDocument();
  const completedSection = screen.getByRole("region", { name: "Completed (1)" });
  expect(within(completedSection).getByText("Completed")).toBeInTheDocument();
  const removeBtn = within(completedSection).getByRole("button", {
    name: "Remove Long task from overlay",
  });
  const rowBtn = within(completedSection).getByRole("button", { name: /^Long task/ });
  expect(rowBtn.contains(removeBtn)).toBe(false);

  await act(async () => {
    for (const cb of overlay.updateListeners) {
      cb({
        revision: 3,
        machineName: "HOST-01",
        rows: [
          {
            instanceId: "inst-1",
            sessionId: "ses_cycle",
            title: "Long task",
            worktree: "Q:/repos/app",
            status: "running",
            shellRunning: false,
            activeChildren: 0,
            tool: "execute",
            removable: false,
          },
        ],
        onlineInstances: 1,
        connectingInstances: 0,
        unavailableInstances: 0,
      });
    }
  });
  expect(screen.queryByText("1 active")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /Completed/ })).not.toBeInTheDocument();
  const reactivatedList = screen.getByRole("list", { name: "Live sessions" });
  expect(within(reactivatedList).getByText("Long task")).toBeInTheDocument();
  expect(within(reactivatedList).getByText("Running")).toBeInTheDocument();
  expect(within(reactivatedList).getByText("execute")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Remove Long task from overlay" }),
  ).not.toBeInTheDocument();

  await act(async () => {
    for (const cb of overlay.updateListeners) {
      cb({
        revision: 4,
        machineName: "HOST-01",
        rows: [
          {
            instanceId: "inst-1",
            sessionId: "ses_cycle",
            title: "Long task",
            worktree: "Q:/repos/app",
            status: "failed",
            shellRunning: false,
            activeChildren: 0,
            tool: null,
            removable: true,
          },
        ],
        onlineInstances: 1,
        connectingInstances: 0,
        unavailableInstances: 0,
      });
    }
  });
  expect(screen.queryByRole("region", { name: /Completed/ })).not.toBeInTheDocument();
  const failedList = screen.getByRole("list", { name: "Live sessions" });
  expect(within(failedList).getByText("Failed")).toBeInTheDocument();
  await user.click(
    within(failedList).getByRole("button", { name: "Remove Long task from overlay" }),
  );
  expect(overlay.dismiss).toHaveBeenCalledWith("inst-1", "ses_cycle");
  expect(overlay.select).not.toHaveBeenCalled();
});
