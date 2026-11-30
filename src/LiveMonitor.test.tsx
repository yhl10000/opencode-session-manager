import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { isSafeMonitorEndpoint } from "./components/LiveMonitor";
import type { MonitorUpdate } from "./lib/monitorApi";
import { catalog } from "./test/fixtures";

const monitor = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("./lib/monitorApi", () => ({
  startMonitor: monitor.start,
  stopMonitor: monitor.stop,
}));

beforeEach(() => {
  localStorage.clear();
  monitor.start.mockReset().mockResolvedValue(17);
  monitor.stop.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {
      invoke: vi.fn(async (command: string) => (command === "get_catalog" ? catalog : undefined)),
    },
  });
});

it("keeps Live Monitor available when the local session catalog cannot load", async () => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {
      invoke: vi.fn(async () => {
        throw new Error("catalog unavailable");
      }),
    },
  });
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledWith([], expect.any(Function)));
  expect(screen.getByText("OpenCode server endpoints")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "OpenCode server endpoints" })).toHaveAttribute("open");
  expect(screen.queryByText("Reading local sessions")).not.toBeInTheDocument();
});

it("keeps passwords in memory across endpoint additions and renders live session state", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await user.type(screen.getByLabelText("Server URL"), "http://127.0.0.1:4096");
  await user.type(screen.getByLabelText("Password (optional)"), "never-store-this");
  await user.click(screen.getByRole("button", { name: "Add server" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "http://[::1]:4097" } });
  await user.click(screen.getByRole("button", { name: "Add server" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(3));
  expect(localStorage.getItem("opencode-session-manager.monitor-endpoints")).toBe(
    '["http://127.0.0.1:4096","http://[::1]:4097"]',
  );
  expect(localStorage.getItem("opencode-session-manager.monitor-endpoints")).not.toContain(
    "never-store-this",
  );
  expect(monitor.start.mock.calls[0]?.[0]).toEqual([]);
  expect(monitor.start.mock.calls[2]?.[0]).toEqual([
    { url: "http://127.0.0.1:4096", password: "never-store-this" },
    { url: "http://[::1]:4097" },
  ]);
  const onUpdate = monitor.start.mock.calls[2]?.[1] as (update: MonitorUpdate) => void;
  const update: MonitorUpdate = {
    instance: { id: "local-a", label: "Dev machine", state: "online", updatedAt: Date.now() },
    sessions: [
      {
        id: "ses_parent",
        parentId: null,
        title: "Build the monitor",
        directory: "Q:/work/monitor",
        projectId: "monitor",
        worktree: "feature/live",
        agent: "Luna",
        model: "nova",
        provider: "local",
        status: "busy",
        outcome: "failed",
        updatedAt: Date.now(),
        tool: "write_file",
        activity: "toolRunning",
        delegated: false,
        canOpen: true,
      },
      {
        id: "ses_child",
        parentId: "ses_parent",
        title: "Review the layout",
        directory: "Q:/work/monitor",
        projectId: "monitor",
        worktree: "feature/live",
        agent: "Luna",
        model: "nova",
        provider: "local",
        status: "idle",
        outcome: null,
        updatedAt: Date.now(),
        tool: null,
        activity: null,
        delegated: true,
        canOpen: false,
      },
    ],
  };
  onUpdate(update);
  expect(await screen.findByText("Build the monitor")).toBeInTheDocument();
  expect(screen.getByText("Failed previously")).toBeInTheDocument();
  expect(screen.getByText("Tool running")).toBeInTheDocument();
  expect(screen.getByText("Review the layout")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Open in tab" })).not.toBeInTheDocument();
  expect(screen.getByText("worktree · feature/live")).toBeInTheDocument();
  const projectTree = document.querySelector(".project-tree");
  if (!projectTree) throw new Error("Project tree was not rendered");
  const projectDisclosure = projectTree.querySelector("summary");
  if (!projectDisclosure) throw new Error("Project disclosure was not rendered");
  expect(projectTree).toHaveAttribute("open");
  fireEvent.click(projectDisclosure);
  expect(projectTree).not.toHaveAttribute("open");
  await act(async () => onUpdate(update));
  expect(projectTree).not.toHaveAttribute("open");
  fireEvent.click(projectDisclosure);

  await user.type(screen.getByRole("searchbox", { name: "Search live sessions" }), "Review");
  expect(screen.getByText("Build the monitor")).toBeInTheDocument();
  expect(screen.getByText("Review the layout")).toBeInTheDocument();
  await user.clear(screen.getByRole("searchbox", { name: "Search live sessions" }));
  await user.click(screen.getByRole("button", { name: "Select Build the monitor" }));
  const details = screen.getByRole("region", { name: "Live session details" });
  expect(within(details).getByText("ses_parent")).toBeInTheDocument();
  expect(within(details).queryByRole("button", { name: "Open in tab" })).not.toBeInTheDocument();
  expect(within(details).getByRole("button", { name: "Copy session ID" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Sessions" }));
  await waitFor(() => expect(monitor.stop).toHaveBeenCalledWith(17));
});

it("rejects non-loopback server addresses", async () => {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await userEvent.type(screen.getByLabelText("Server URL"), "http://example.com:4096");
  await userEvent.click(screen.getByRole("button", { name: "Add server" }));
  expect(screen.getByRole("alert")).toHaveTextContent("IPv4 or IPv6 loopback address");
  expect(localStorage.getItem("opencode-session-manager.monitor-endpoints")).toBe("[]");
});

it.each([
  ["IPv4 loopback", "http://127.0.0.1:4096", true],
  ["IPv6 loopback", "http://[::1]:4096", true],
  ["IPv6 with a trailing slash", "http://[::1]:4096/", true],
  ["HTTPS endpoints", "https://[::1]:8443", false],
  ["expanded IPv6 loopback", "http://[0:0:0:0:0:0:0:1]:8443", true],
  ["localhost names", "http://localhost:4096", false],
  ["missing explicit port", "http://127.0.0.1", false],
  ["default port", "http://127.0.0.1:80", false],
  ["credentials", "http://user:pass@127.0.0.1:4096", false],
  ["path", "http://127.0.0.1:4096/api", false],
  ["query", "http://127.0.0.1:4096?token=secret", false],
  ["fragment", "http://[::1]:4096#monitor", false],
  ["non-loopback IP", "http://192.168.1.10:4096", false],
] as const)("accepts only safe loopback endpoints (%s)", (_name, value, valid) => {
  expect(isSafeMonitorEndpoint(value)).toBe(valid);
});

it("keeps old delayed starts from stopping a newer Strict Mode subscription", async () => {
  let resolveFirst: ((id: number) => void) | undefined;
  monitor.start
    .mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveFirst = resolve;
        }),
    )
    .mockResolvedValueOnce(18)
    .mockResolvedValue(19);
  const user = userEvent.setup();
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(2));
  await user.type(screen.getByLabelText("Server URL"), "http://127.0.0.1:4096");
  await user.click(screen.getByRole("button", { name: "Add server" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(3));
  await act(async () => resolveFirst?.(17));
  await waitFor(() => expect(monitor.stop).toHaveBeenCalledWith(17));
  expect(monitor.stop).not.toHaveBeenCalledWith(19);
  await user.click(screen.getByRole("button", { name: "Sessions" }));
  await waitFor(() => expect(monitor.stop).toHaveBeenCalledWith(19));
  expect(monitor.stop).toHaveBeenCalledWith(18);
});

it("shows empty and disconnected instances without treating a quiet online source as stale", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await user.type(screen.getByLabelText("Server URL"), "http://127.0.0.1:4096");
  await user.click(screen.getByRole("button", { name: "Add server" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledTimes(2));
  const onUpdate = monitor.start.mock.calls[1]?.[1] as (update: MonitorUpdate) => void;
  const session: MonitorUpdate["sessions"][number] = {
    id: "ses_shared",
    parentId: null,
    title: "Shared job",
    directory: "Q:/work/shared",
    projectId: null,
    worktree: null,
    agent: null,
    model: null,
    provider: null,
    status: "unknown",
    outcome: null,
    updatedAt: null,
    tool: null,
    activity: "unrecognized private payload",
    delegated: false,
    canOpen: true,
  };
  onUpdate({
    instance: { id: "source-a", label: "Offline source", state: "disconnected", updatedAt: null },
    sessions: [session],
  });
  onUpdate({
    instance: {
      id: "source-b",
      label: "Quiet source",
      state: "online",
      updatedAt: Date.now() - 70_000,
    },
    sessions: [session],
  });
  onUpdate({
    instance: {
      id: "source-empty",
      label: "Empty online source",
      state: "online",
      updatedAt: null,
    },
    sessions: [],
  });
  onUpdate({
    instance: {
      id: "source-unauthorized",
      label: "Unauthorized source",
      state: "unauthorized",
      updatedAt: null,
    },
    sessions: [],
  });
  onUpdate({
    instance: {
      id: "source-unsupported",
      label: "Unsupported source",
      state: "unsupported",
      updatedAt: null,
    },
    sessions: [],
  });

  expect(await screen.findByText("Offline source")).toBeInTheDocument();
  expect(screen.getByText("Disconnected")).toBeInTheDocument();
  expect(screen.getByText("Quiet source")).toBeInTheDocument();
  expect(screen.getAllByText("Online")).toHaveLength(2);
  expect(screen.getByText("Empty online source")).toBeInTheDocument();
  expect(screen.getByText("Unauthorized source")).toBeInTheDocument();
  expect(screen.getByText("Unauthorized")).toBeInTheDocument();
  expect(screen.getByText("Unsupported source")).toBeInTheDocument();
  expect(screen.getByText("Unsupported server")).toBeInTheDocument();
  expect(screen.queryByText("Stale")).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Select Shared job" })).toHaveLength(2);
  expect(screen.getAllByText("Also active in 1 other instances")).toHaveLength(2);
  expect(screen.queryByText("unrecognized private payload")).not.toBeInTheDocument();
  const liveCount = screen.getByText("Total sessions").closest<HTMLElement>(".live-count");
  if (!liveCount) throw new Error("Total session counter was not rendered");
  expect(within(liveCount).getByText("1")).toBeInTheDocument();
  expect(screen.getByText("Active instances").parentElement).toHaveTextContent("2");
  const sharedSessionButtons = screen.getAllByRole("button", { name: "Select Shared job" });
  expect(sharedSessionButtons).toHaveLength(2);
  await user.click(sharedSessionButtons[0] ?? document.body);
  const details = screen.getByRole("region", { name: "Live session details" });
  expect(within(details).queryByRole("button", { name: "Open in tab" })).not.toBeInTheDocument();
  expect(within(details).getByRole("button", { name: "Copy session ID" })).toBeEnabled();
});

it("breaks malformed parent cycles before building session trees", async () => {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const session = (id: string, parentId: string): MonitorUpdate["sessions"][number] => ({
    id,
    parentId,
    title: `Cycle ${id}`,
    directory: "Q:/work/cycle",
    projectId: "cycle",
    worktree: null,
    agent: null,
    model: null,
    provider: null,
    status: "running",
    outcome: null,
    updatedAt: Date.now(),
    tool: null,
    activity: null,
    delegated: false,
    canOpen: false,
  });
  onUpdate({
    instance: {
      id: "cycle-service",
      label: "Cycle service",
      state: "online",
      updatedAt: Date.now(),
    },
    sessions: [session("ses_one", "ses_two"), session("ses_two", "ses_one")],
  });
  expect(await screen.findByRole("button", { name: "Select Cycle ses_one" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Cycle ses_two" })).toBeInTheDocument();
});
