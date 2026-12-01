import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { isSafeMonitorEndpoint } from "./components/LiveMonitor";
import { PAGE_SIZE } from "./lib/catalog";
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
  expect(screen.getByText("worktree · live")).toBeInTheDocument();
  const projectTree = document.querySelector(".project-tree");
  if (!projectTree) throw new Error("Project tree was not rendered");
  const projectDisclosure = projectTree.querySelector("summary");
  if (!projectDisclosure) throw new Error("Project disclosure was not rendered");
  expect(projectTree).toHaveAttribute("open");
  await user.click(projectDisclosure);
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
  expect(within(details).getByText("Project name").nextElementSibling).toHaveTextContent("live");
  expect(within(details).getByText("monitor")).toBeInTheDocument();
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
  expect(screen.getByRole("button", { name: "Total sessions: 1" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getAllByRole("button", { name: "Select Shared job" })).toHaveLength(2);
  expect(screen.getAllByText("Also active in 1 other instances")).toHaveLength(2);
  expect(screen.queryByText("unrecognized private payload")).not.toBeInTheDocument();
  const liveCount = screen.getByText("Total sessions").closest<HTMLElement>(".live-count");
  if (!liveCount) throw new Error("Total session counter was not rendered");
  expect(within(liveCount).getByText("1")).toBeInTheDocument();
  expect(screen.getByText("Active instances").parentElement).toHaveTextContent("2");
  for (const label of ["Offline source", "Quiet source"]) {
    const labelElement = screen.getByText(label);
    const instanceTree = labelElement.closest("details.instance-tree");
    const projectSummary = instanceTree?.querySelector(".project-tree > summary");
    const instanceSummary = labelElement.closest("summary");
    if (!instanceTree || !instanceSummary || !projectSummary)
      throw new Error(`${label} did not expose its tree disclosures`);
    await user.click(instanceSummary);
    await user.click(projectSummary);
  }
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

it("highlights active nested rows and counts running versus retrying descendants without the parent", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const session = (
    id: string,
    title: string,
    parentId: string | null,
    status: MonitorUpdate["sessions"][number]["status"],
  ): MonitorUpdate["sessions"][number] => ({
    id,
    parentId,
    title,
    directory: "Q:/work/monitor",
    projectId: "monitor",
    worktree: "feature/activity",
    agent: "Luna",
    model: "nova",
    provider: "local",
    status,
    outcome: null,
    updatedAt: Date.now(),
    tool: null,
    activity: null,
    delegated: parentId !== null,
    canOpen: false,
  });
  const update: MonitorUpdate = {
    instance: { id: "local", label: "Dev machine", state: "online", updatedAt: Date.now() },
    sessions: [
      session("ses_busy", "Busy main", null, "busy"),
      session("ses_idle", "Idle child", "ses_busy", "idle"),
      session("ses_running", "Running grandchild", "ses_idle", "running"),
      session("ses_retry", "Retrying child", "ses_busy", "retry"),
    ],
  };
  await act(async () => onUpdate(update));

  const busyRow = screen.getByRole("button", { name: "Select Busy main" });
  const idleRow = screen.getByRole("button", { name: "Select Idle child" });
  const runningRow = screen.getByRole("button", { name: "Select Running grandchild" });
  const retryRow = screen.getByRole("button", { name: "Select Retrying child" });
  expect(busyRow).toHaveTextContent("Busy main");
  expect(busyRow.closest(".live-session-row")).toHaveClass("active");
  expect(idleRow).toHaveTextContent("Idle child");
  expect(idleRow.closest(".live-session-row")).not.toHaveClass("active", "retry");
  expect(runningRow).toHaveTextContent("Running grandchild");
  expect(runningRow.closest(".live-session-row")).toHaveClass("active");
  expect(retryRow).toHaveTextContent("Retrying child");
  expect(retryRow.closest(".live-session-row")).toHaveClass("retry");
  expect(screen.getAllByText("2 running")).toHaveLength(3);
  expect(screen.getAllByText("1 retrying")).toHaveLength(4);

  const busyNode = busyRow.closest(".session-node");
  if (!busyNode) throw new Error("Busy row was not nested in a session node");
  const childBranch = busyNode.querySelector(":scope > details.child-tree");
  if (!childBranch) throw new Error("Busy row did not expose its child branch");
  const childSummary = childBranch.querySelector<HTMLElement>(":scope > summary");
  if (!childSummary) throw new Error("Child branch summary was not rendered");
  expect(within(childSummary).getByText("1 running")).toBeInTheDocument();
  expect(within(childSummary).getByText("1 retrying")).toBeInTheDocument();
  expect(within(childSummary).queryByText("2 running")).not.toBeInTheDocument();

  const idleNode = idleRow.closest(".session-node");
  if (!idleNode) throw new Error("Idle row was not nested in a session node");
  const idleChildSummary = idleNode.querySelector<HTMLElement>(
    ":scope > details.child-tree > summary",
  );
  if (!idleChildSummary) throw new Error("Idle row did not expose its child branch");
  expect(within(idleChildSummary).getByText("1 running")).toBeInTheDocument();
  expect(within(idleChildSummary).queryByText("1 retrying")).not.toBeInTheDocument();

  await user.click(childSummary);
  expect(childBranch).not.toHaveAttribute("open");
  await act(async () => onUpdate(update));
  expect(childBranch).not.toHaveAttribute("open");
  expect(within(childSummary).getByText("1 running")).toBeInTheDocument();
});

it("opens active branches by default and temporarily reveals manually collapsed search matches", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const update = (status: MonitorUpdate["sessions"][number]["status"]): MonitorUpdate => ({
    instance: { id: "local", label: "Dev machine", state: "online", updatedAt: Date.now() },
    sessions: [
      {
        id: "ses_idle",
        parentId: null,
        title: "Idle session",
        directory: "Q:/work/alpha",
        projectId: "alpha",
        worktree: null,
        agent: "Luna",
        model: "nova",
        provider: "local",
        status,
        outcome: null,
        updatedAt: Date.now(),
        tool: null,
        activity: null,
        delegated: false,
        canOpen: false,
      },
    ],
  });
  await act(async () => onUpdate(update("idle")));
  const instance = document.querySelector(".instance-tree");
  const project = document.querySelector(".project-tree");
  if (!instance || !project) throw new Error("Tree disclosures were not rendered");
  expect(instance).toHaveAttribute("open");
  expect(project).toHaveAttribute("open");

  await act(async () => onUpdate(update("busy")));
  expect(instance).toHaveAttribute("open");
  expect(project).toHaveAttribute("open");
  const projectSummary = project.querySelector("summary");
  if (!projectSummary) throw new Error("Project summary was not rendered");
  await user.click(projectSummary);
  expect(project).not.toHaveAttribute("open");
  await act(async () => onUpdate(update("running")));
  expect(project).not.toHaveAttribute("open");

  const search = screen.getByRole("searchbox", { name: "Search live sessions" });
  await user.type(search, "Idle session");
  expect(project).toHaveAttribute("open");
  expect(screen.getByRole("button", { name: "Select Idle session" })).toBeInTheDocument();
  await user.clear(search);
  expect(project).not.toHaveAttribute("open");

  await user.click(projectSummary);
  expect(project).toHaveAttribute("open");
  await user.type(search, "Idle session");
  await user.click(projectSummary);
  expect(project).toHaveAttribute("open");
  await user.clear(search);
  expect(project).toHaveAttribute("open");
});

it("filters from overview cards in one click and keeps counts independent of the selected filter", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const session = (
    id: string,
    title: string,
    parentId: string | null,
    status: MonitorUpdate["sessions"][number]["status"],
  ): MonitorUpdate["sessions"][number] => ({
    id,
    parentId,
    title,
    directory: "Q:/work/monitor",
    projectId: "monitor",
    worktree: null,
    agent: null,
    model: "nova",
    provider: "local",
    status,
    outcome: null,
    updatedAt: Date.now(),
    tool: null,
    activity: null,
    delegated: parentId !== null,
    canOpen: false,
  });
  await act(async () => {
    onUpdate({
      instance: { id: "online", label: "Online machine", state: "online", updatedAt: Date.now() },
      sessions: [
        session("ses_busy", "Busy main", null, "busy"),
        session("ses_idle", "Idle child", "ses_busy", "idle"),
        session("ses_running", "Running grandchild", "ses_idle", "running"),
        session("ses_retry", "Retrying child", "ses_busy", "retry"),
        session("ses_waiting", "Unknown grandchild", "ses_retry", "unknown"),
        session("ses_unknown", "Unknown session", null, "unknown"),
      ],
    });
    onUpdate({
      instance: {
        id: "offline",
        label: "Offline machine",
        state: "disconnected",
        updatedAt: null,
      },
      sessions: [session("ses_offline_busy", "Offline busy", null, "busy")],
    });
  });

  const total = screen.getByRole("button", { name: "Total sessions: 7" });
  const running = screen.getByRole("button", { name: "Running: 3" });
  const retrying = screen.getByRole("button", { name: "Retrying: 1" });
  const idle = screen.getByRole("button", { name: "Idle: 1" });
  const activeInstances = screen.getByRole("button", { name: "Active instances: 1" });
  expect(total).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("combobox", { name: "Status" })).not.toBeInTheDocument();

  await user.click(running);
  expect(running).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Select Busy main" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Running grandchild" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Offline busy" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Retrying child" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Select Unknown grandchild" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Select Unknown session" })).not.toBeInTheDocument();
  expect(total).toHaveTextContent("7");

  await user.click(running);
  expect(total).toHaveAttribute("aria-pressed", "true");
  await user.click(retrying);
  expect(retrying).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Select Retrying child" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Select Running grandchild" }),
  ).not.toBeInTheDocument();
  await user.click(idle);
  expect(idle).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Select Idle child" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Select Retrying child" })).not.toBeInTheDocument();

  await user.click(activeInstances);
  expect(activeInstances).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Online machine")).toBeInTheDocument();
  expect(screen.queryByText("Offline machine")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Unknown session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Retrying child" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Idle child" })).toBeInTheDocument();
  await user.click(activeInstances);
  expect(total).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Offline machine")).toBeInTheDocument();
});

it("keeps idle project headers discoverable and opens the newest usable project and worktree", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const session = (
    id: string,
    projectId: string,
    directory: string,
    worktree: string,
    updatedAt: number,
  ): MonitorUpdate["sessions"][number] => ({
    id,
    parentId: null,
    title: id,
    directory,
    projectId,
    worktree,
    agent: null,
    model: null,
    provider: null,
    status: "idle",
    outcome: null,
    updatedAt,
    tool: null,
    activity: null,
    delegated: false,
    canOpen: false,
  });
  const alphaPath = "C:/repos/Alpha";
  const betaPath = "D:/workspace/Beta";
  const globalPath = "C:/Users/hoyu/.config/opencode/global";
  const sessions: MonitorUpdate["sessions"] = [
    ...Array.from({ length: 20 }, (_, index) =>
      session(
        `Alpha session ${index}`,
        "project_alpha_opaque_2026",
        `${alphaPath}/src`,
        alphaPath,
        100 + index,
      ),
    ),
    ...Array.from({ length: 10 }, (_, index) =>
      session(
        `Beta old session ${index}`,
        "project_beta_opaque_2026",
        `${betaPath}/src`,
        `${betaPath}/beta-old`,
        200 + index,
      ),
    ),
    ...Array.from({ length: 10 }, (_, index) =>
      session(
        `Beta recent session ${index}`,
        "project_beta_opaque_2026",
        `${betaPath}/src`,
        `${betaPath}/beta-new`,
        300 + index,
      ),
    ),
    ...Array.from({ length: 25 }, (_, index) =>
      session(
        `Global session ${index}`,
        "global",
        `${globalPath}/src`,
        `${globalPath}/global-recent`,
        400 + index,
      ),
    ),
  ];
  const update: MonitorUpdate = {
    instance: { id: "local", label: "Dev machine", state: "online", updatedAt: Date.now() },
    sessions,
  };
  await act(async () => onUpdate(update));

  const instance = document.querySelector(".instance-tree");
  if (!instance) throw new Error("Instance heading was not rendered");
  expect(instance).toHaveAttribute("open");
  const alphaSummary = screen.getByText("Project Alpha").closest("summary");
  const betaSummary = screen.getByText("Project beta-new").closest("summary");
  const globalSummary = screen.getByText("Global").closest("summary");
  if (!alphaSummary || !betaSummary || !globalSummary)
    throw new Error("Friendly project headings were not rendered");
  const alphaProject = alphaSummary.closest("details.project-tree");
  const betaProject = betaSummary.closest("details.project-tree");
  const globalProject = globalSummary.closest("details.project-tree");
  if (!alphaProject || !betaProject || !globalProject)
    throw new Error("Project details were not rendered");
  expect(alphaProject).not.toHaveAttribute("open");
  expect(betaProject).not.toHaveAttribute("open");
  expect(globalProject).toHaveAttribute("open");
  expect(screen.queryByText("Project global")).not.toBeInTheDocument();
  expect(alphaSummary.title).toContain(alphaPath);
  expect(alphaSummary.title).toContain("project_alpha_opaque_2026");
  expect(globalSummary.title).toContain(globalPath);
  expect(globalSummary.title).toContain("global");

  const globalWorktreeSummary = screen
    .getByText("worktree · global-recent")
    .closest<HTMLElement>("summary");
  if (!globalWorktreeSummary) throw new Error("Recent worktree heading was not rendered");
  const globalWorktree = globalWorktreeSummary.closest<HTMLDetailsElement>("details.worktree-tree");
  if (!globalWorktree) throw new Error("Recent worktree was not rendered");
  expect(globalWorktree).toHaveAttribute("open");
  expect(globalWorktreeSummary.title).toContain(`${globalPath}/global-recent`);
  expect(
    within(globalWorktree).getByRole("button", { name: "Select Global session 24" }),
  ).toBeVisible();
  expect(
    within(globalWorktree).getAllByRole("button", { name: /Select Global session/ }),
  ).toHaveLength(PAGE_SIZE);
  expect(within(globalWorktree).getByRole("button", { name: "Load 5 more" })).toBeVisible();
  const search = screen.getByRole("searchbox", { name: "Search live sessions" });
  await user.type(search, "Global session 0");
  expect(screen.getByRole("button", { name: "Select Global session 0" })).toBeInTheDocument();
  await user.clear(search);
  await user.click(within(globalWorktree).getByRole("button", { name: "Load 5 more" }));
  expect(
    within(globalWorktree).getAllByRole("button", { name: /Select Global session/ }),
  ).toHaveLength(25);

  const idleFilter = screen.getByRole("button", { name: "Idle: 65" });
  await user.click(idleFilter);
  expect(idleFilter).toHaveAttribute("aria-pressed", "true");
  expect(globalProject).toHaveAttribute("open");
  expect(betaProject).not.toHaveAttribute("open");
  await user.click(screen.getByRole("button", { name: "Total sessions: 65" }));

  const betaSummaryAfterFilter = screen
    .getByText("Project beta-new")
    .closest<HTMLElement>("summary");
  const betaProjectAfterFilter =
    betaSummaryAfterFilter?.closest<HTMLDetailsElement>("details.project-tree");
  if (!betaSummaryAfterFilter || !betaProjectAfterFilter)
    throw new Error("Beta project summary was not rendered after changing filters");
  await user.click(betaSummaryAfterFilter);
  expect(betaProjectAfterFilter).toHaveAttribute("open");
  const betaWorktreeSummaries = within(betaProjectAfterFilter).getAllByText(/worktree · beta-/);
  expect(betaWorktreeSummaries).toHaveLength(2);
  const betaRecentSummary = screen.getByText("worktree · beta-new").closest<HTMLElement>("summary");
  const betaOldSummary = screen.getByText("worktree · beta-old").closest<HTMLElement>("summary");
  if (!betaRecentSummary || !betaOldSummary)
    throw new Error("Beta worktree headings were not rendered");
  const betaRecentWorktree = betaRecentSummary.closest<HTMLDetailsElement>("details.worktree-tree");
  const betaOldWorktree = betaOldSummary.closest<HTMLDetailsElement>("details.worktree-tree");
  if (!betaRecentWorktree || !betaOldWorktree)
    throw new Error("Beta worktree branches were not rendered");
  expect(betaRecentWorktree).toHaveAttribute("open");
  expect(betaOldWorktree).not.toHaveAttribute("open");
  expect(
    within(betaRecentWorktree).getByRole("button", { name: "Select Beta recent session 9" }),
  ).toBeVisible();
  await user.click(betaSummaryAfterFilter);
  expect(betaProjectAfterFilter).not.toHaveAttribute("open");

  const transitioned = sessions.map((item) =>
    item.id === "Beta recent session 9"
      ? { ...item, status: "busy" as const, updatedAt: Date.now() }
      : item,
  );
  await act(async () => onUpdate({ ...update, sessions: transitioned }));
  const betaAfterTransition = screen
    .getByText("Project beta-new")
    .closest<HTMLElement>("summary")
    ?.closest<HTMLDetailsElement>("details.project-tree");
  expect(betaAfterTransition).not.toBeNull();
  expect(betaAfterTransition).not.toHaveAttribute("open");
  expect(screen.getByRole("button", { name: "Running: 1" })).toBeInTheDocument();
});

it("uses worktree basenames instead of shared cwd basenames for project names", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  await act(async () =>
    onUpdate({
      instance: { id: "local", label: "Dev machine", state: "online", updatedAt: Date.now() },
      sessions: [
        {
          id: "ses_recent_main",
          parentId: null,
          title: "Recent main root",
          directory: "C:\\repo\\recent-main\\src",
          projectId: "project_recent_main_opaque",
          worktree: "C:\\repo\\recent-main",
          agent: null,
          model: null,
          provider: null,
          status: "idle",
          outcome: null,
          updatedAt: 100,
          tool: null,
          activity: null,
          delegated: false,
          canOpen: false,
        },
        {
          id: "ses_other_recent",
          parentId: null,
          title: "Other recent root",
          directory: "D:\\repo\\other-recent\\src",
          projectId: "project_other_recent_opaque",
          worktree: "D:\\repo\\other-recent",
          agent: null,
          model: null,
          provider: null,
          status: "idle",
          outcome: null,
          updatedAt: 200,
          tool: null,
          activity: null,
          delegated: false,
          canOpen: false,
        },
      ],
    }),
  );

  const recentMainSummary = screen.getByText("Project recent-main").closest("summary");
  const otherRecentSummary = screen.getByText("Project other-recent").closest("summary");
  if (!recentMainSummary || !otherRecentSummary)
    throw new Error("Project summaries did not use their known worktree names");
  expect(screen.queryByText("Project src")).not.toBeInTheDocument();
  expect(recentMainSummary.title).toContain("C:\\repo\\recent-main\\src");
  expect(recentMainSummary.title).toContain("project_recent_main_opaque");
  expect(otherRecentSummary.title).toContain("D:\\repo\\other-recent\\src");
  expect(otherRecentSummary.title).toContain("project_other_recent_opaque");
  const recentProject = otherRecentSummary.closest("details.project-tree");
  const recentWorktree = recentProject?.querySelector("details.worktree-tree");
  expect(recentProject).toHaveAttribute("open");
  expect(recentWorktree).toHaveAttribute("open");
});

it("shows shell commands and states for only the selected session", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const baseUpdate: MonitorUpdate = {
    instance: { id: "local", label: "Dev machine", state: "online", updatedAt: Date.now() },
    sessions: [
      {
        id: "ses_shells",
        parentId: null,
        title: "Shell details",
        directory: "Q:/work/shells",
        projectId: "shells",
        worktree: null,
        agent: null,
        model: null,
        provider: null,
        status: "idle",
        outcome: null,
        updatedAt: Date.now(),
        tool: null,
        activity: null,
        delegated: false,
        canOpen: false,
      },
      {
        id: "ses_other",
        parentId: null,
        title: "No shell info",
        directory: "Q:/work/other",
        projectId: "other",
        worktree: null,
        agent: null,
        model: null,
        provider: null,
        status: "idle",
        outcome: null,
        updatedAt: Date.now(),
        tool: null,
        activity: null,
        delegated: false,
        canOpen: false,
      },
    ],
  };
  await act(async () => onUpdate(baseUpdate));
  const shellRow = screen.getByRole("button", { name: "Select Shell details" });
  expect(shellRow).not.toHaveTextContent("Shell running");
  await user.click(screen.getByRole("button", { name: "Select Shell details" }));
  const details = screen.getByRole("region", { name: "Live session details" });
  expect(within(details).queryByRole("region", { name: "Shell commands" })).not.toBeInTheDocument();

  const updateWithShells = {
    ...baseUpdate,
    sessions: baseUpdate.sessions.map((current, index) =>
      index === 0
        ? {
            ...current,
            shells: [
              {
                id: "shell_new",
                command: "npm run dev -- --host 127.0.0.1",
                status: "running" as const,
                exitCode: null,
              },
              {
                id: "shell_old",
                command: "node build.js",
                status: "exited" as const,
                exitCode: 0,
              },
            ],
          }
        : current,
    ),
  } satisfies MonitorUpdate;
  await act(async () => onUpdate(updateWithShells));
  expect(shellRow).toHaveTextContent("Shell running");
  expect(shellRow).not.toHaveTextContent("Shell exited");
  const shellSection = within(details).getByRole("region", { name: "Shell commands" });
  const commands = within(shellSection).getAllByText(/npm run dev|node build\.js/);
  expect(commands.map((command) => command.textContent)).toEqual([
    "npm run dev -- --host 127.0.0.1",
    "node build.js",
  ]);
  expect(within(shellSection).getByText("Running")).toBeInTheDocument();
  expect(within(shellSection).getByText("Exited")).toBeInTheDocument();
  expect(within(shellSection).getByText("Exit code: 0")).toBeInTheDocument();
  expect(within(shellSection).queryByText("shell_old")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Select No shell info" }));
  expect(within(details).queryByRole("region", { name: "Shell commands" })).not.toBeInTheDocument();
  expect(within(details).queryByText("npm run dev -- --host 127.0.0.1")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select No shell info" })).not.toHaveTextContent(
    "Shell running",
  );
});

it("sorts instances, projects, worktrees, roots, and children by latest activity and title", async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "Live Monitor" }));
  await waitFor(() => expect(monitor.start).toHaveBeenCalledOnce());
  const onUpdate = monitor.start.mock.calls[0]?.[1] as (update: MonitorUpdate) => void;
  const makeSession = (
    id: string,
    title: string,
    projectId: string,
    worktree: string,
    updatedAt: number,
    parentId: string | null = null,
    status: MonitorUpdate["sessions"][number]["status"] = "running",
  ): MonitorUpdate["sessions"][number] => ({
    id,
    parentId,
    title,
    directory: `Q:/work/${projectId}`,
    projectId,
    worktree: `Q:/work/${projectId}/${worktree}`,
    agent: null,
    model: null,
    provider: null,
    status,
    outcome: null,
    updatedAt,
    tool: null,
    activity: null,
    delegated: parentId !== null,
    canOpen: false,
    shells: [],
  });

  await act(async () => {
    onUpdate({
      instance: { id: "inst-old", label: "Zebra Older Instance", state: "online", updatedAt: 100 },
      sessions: [makeSession("ses_inst_old", "Old instance root", "proj-old", "wt-old", 100)],
    });
    onUpdate({
      instance: { id: "inst-new", label: "Alpha Newer Instance", state: "online", updatedAt: 50 },
      sessions: [
        makeSession("ses_p1_old", "Proj1 older wt root", "proj-1", "wt-a-old", 200),
        makeSession("ses_p1_new", "Proj1 newer wt root", "proj-1", "wt-b-new", 400),
        makeSession("ses_p2_parent", "Proj2 parent", "proj-2", "wt-main", 300),
        makeSession("ses_p2_child_old", "Child old", "proj-2", "wt-main", 350, "ses_p2_parent"),
        makeSession("ses_p2_child_new", "Child newest", "proj-2", "wt-main", 900, "ses_p2_parent"),
      ],
    });
  });

  const instanceNames = Array.from(document.querySelectorAll(".instance-name")).map(
    (el) => el.textContent,
  );
  expect(instanceNames).toEqual(["Alpha Newer Instance", "Zebra Older Instance"]);

  const newerInstance = screen.getByText("Alpha Newer Instance").closest("details.instance-tree");
  if (!newerInstance) throw new Error("Newer instance tree missing");
  const projectSummaries = Array.from(
    newerInstance.querySelectorAll(":scope > .instance-contents > details.project-tree > summary"),
  ).map((el) => el.textContent);
  expect(projectSummaries[0]).toContain("wt-main");
  expect(projectSummaries[1]).toContain("wt-b-new");

  const proj1Tree = screen.getByText("Project wt-b-new").closest("details.project-tree");
  if (!proj1Tree) throw new Error("Proj1 tree missing");
  const wtSummaries = Array.from(
    proj1Tree.querySelectorAll(":scope > details.worktree-tree > summary"),
  ).map((el) => el.textContent);
  expect(wtSummaries[0]).toContain("wt-b-new");
  expect(wtSummaries[1]).toContain("wt-a-old");

  const parentNode = screen
    .getByRole("button", { name: "Select Proj2 parent" })
    .closest(".session-node");
  if (!parentNode) throw new Error("Parent node missing");
  const childTitles = Array.from(
    parentNode.querySelectorAll(":scope > details.child-tree .session-title"),
  ).map((el) => el.textContent);
  expect(childTitles).toEqual(["Child newest", "Child old"]);

  await user.selectOptions(screen.getByLabelText("Sort by"), "title");
  const childTitlesByName = Array.from(
    parentNode.querySelectorAll(":scope > details.child-tree .session-title"),
  ).map((el) => el.textContent);
  expect(childTitlesByName).toEqual(["Child newest", "Child old"]);
  const wtSummariesByTitle = Array.from(
    proj1Tree.querySelectorAll(":scope > details.worktree-tree > summary"),
  ).map((el) => el.textContent);
  expect(wtSummariesByTitle[0]).toContain("wt-a-old");
  expect(wtSummariesByTitle[1]).toContain("wt-b-new");
});
