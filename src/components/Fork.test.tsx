import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { catalog, session, v2Catalog } from "../test/fixtures";

const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();

beforeEach(() => {
  invoke.mockReset();
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: { invoke: (command: string, args: Record<string, unknown>) => invoke(command, args) },
  });
});

it("hides Fork session for V1 catalogs and shows it for V2 version formats", async () => {
  invoke.mockImplementation(async (command, args) => {
    if (command === "get_catalog") return catalog;
    if (command === "get_session_detail") {
      return {
        session: session({ id: String(args?.["sessionId"]) }),
        preview: [],
        previewTruncated: false,
      };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  const { unmount } = render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /Select Fix routing/ }));
  expect(screen.queryByRole("button", { name: "Fork session" })).not.toBeInTheDocument();
  unmount();

  for (const version of ["2.4.2", "v2.4.2", "opencode v2.4.2"]) {
    invoke.mockImplementation(async (command, args) => {
      if (command === "get_catalog") return { ...v2Catalog, opencodeVersion: version };
      if (command === "get_session_detail") {
        return {
          session: session({ id: String(args?.["sessionId"]), title: "Main V2" }),
          preview: [],
          previewTruncated: false,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const view = render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /Select Untitled session/ }));
    expect(screen.getByRole("button", { name: "Fork session" })).toBeInTheDocument();
    view.unmount();
  }
});

it.each([
  { scenario: "opens the new fork by default", open: true, launchFails: false },
  { scenario: "skips opening when unchecked", open: false, launchFails: false },
  { scenario: "keeps the fork if opening fails", open: true, launchFails: true },
])("pins Full fork before loading and $scenario", async ({ open, launchFails }) => {
  const forked = session({ id: "ses_forked", title: "Forked copy", updatedAt: 99 });
  const nextCatalog = { ...v2Catalog, sessions: [forked, ...v2Catalog.sessions] };
  invoke.mockImplementation(async (command, args) => {
    if (command === "get_catalog") return v2Catalog;
    if (command === "get_session_detail") {
      const target =
        nextCatalog.sessions.find((item) => item.id === args?.["sessionId"]) ??
        session({ id: String(args?.["sessionId"]) });
      return { session: target, preview: [], previewTruncated: false };
    }
    if (command === "get_fork_points") return new Promise(() => undefined);
    if (command === "fork_session") return { catalog: nextCatalog, sessionId: "ses_forked" };
    if (command === "launch_session") {
      if (launchFails) throw new Error("Terminal unavailable");
      return "Dispatched safe launch";
    }
    throw new Error(`Unexpected command: ${command}`);
  });

  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /Select Untitled session/ }));
  await userEvent.click(screen.getByRole("button", { name: "Fork session" }));

  const dialog = screen.getByRole("dialog", { name: "Fork session" });
  const fullButton = within(dialog).getByRole("button", { name: /Full fork/ });
  const createFork = within(dialog).getByRole("button", { name: "Create Fork" });
  const openNewSession = within(dialog).getByRole("checkbox", { name: "Open new session" });
  expect(openNewSession).toBeChecked();
  if (!open) await userEvent.click(openNewSession);
  expect(fullButton).toBeEnabled();
  expect(createFork).toBeDisabled();
  await userEvent.click(fullButton);
  expect(fullButton).toHaveAttribute("aria-pressed", "true");
  expect(invoke.mock.calls.filter(([command]) => command === "fork_session")).toHaveLength(0);
  await userEvent.click(createFork);

  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("fork_session", {
      sessionId: "ses_v2",
      beforeMessageId: null,
    }),
  );
  expect(screen.queryByRole("dialog", { name: "Fork session" })).not.toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Forked copy" })).toBeInTheDocument();
  if (open) {
    expect(invoke).toHaveBeenCalledWith("launch_session", { sessionId: "ses_forked", mode: "tab" });
  } else {
    expect(invoke.mock.calls.filter(([command]) => command === "launch_session")).toHaveLength(0);
  }
  if (launchFails) {
    expect(await screen.findByRole("alert")).toHaveTextContent("Terminal unavailable");
    expect(invoke.mock.calls.filter(([command]) => command === "fork_session")).toHaveLength(1);
  }
});

it("loads older fork points, searches across candidates, forks before chosen message, and never falls back to Full on error", async () => {
  invoke.mockImplementation(async (command, args) => {
    if (command === "get_catalog") return v2Catalog;
    if (command === "get_session_detail") {
      return {
        session: v2Catalog.sessions[0] ?? session({ id: "ses_v2" }),
        preview: [],
        previewTruncated: false,
      };
    }
    if (command === "get_fork_points") {
      const query = String(args?.["query"] ?? "");
      if (query === "routing") {
        if (args?.["beforeSeq"] === null) {
          return {
            messages: [
              { id: "msg_match_2", role: "user", text: "Fix routing regression", createdAt: 3000 },
            ],
            nextBeforeSeq: 7,
          };
        }
        return {
          messages: [
            { id: "msg_match_1", role: "user", text: "Initial routing plan", createdAt: 1000 },
          ],
          nextBeforeSeq: null,
        };
      }
      if (args?.["beforeSeq"] === null) {
        return {
          messages: [{ id: "msg_2", role: "user", text: "Second prompt", createdAt: 2000 }],
          nextBeforeSeq: 2,
        };
      }
      return {
        messages: [{ id: "msg_1", role: "user", text: "First prompt", createdAt: 1000 }],
        nextBeforeSeq: null,
      };
    }
    if (command === "fork_session") {
      throw new Error("Session fork failed: database locked");
    }
    throw new Error(`Unexpected command: ${command}`);
  });

  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /Select Untitled session/ }));
  await userEvent.click(screen.getByRole("button", { name: "Fork session" }));

  const dialog = screen.getByRole("dialog", { name: "Fork session" });
  const createFork = within(dialog).getByRole("button", { name: "Create Fork" });
  const initialRow = await within(dialog).findByRole("button", { name: /Second prompt/ });
  expect(initialRow.querySelector("time")).not.toBeNull();
  expect(within(initialRow).queryByText("User")).not.toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("get_fork_points", {
    sessionId: "ses_v2",
    beforeSeq: null,
    query: "",
  });

  const searchInput = within(dialog).getByRole("searchbox", { name: "Search messages" });
  await userEvent.click(initialRow);
  expect(createFork).toBeEnabled();
  await userEvent.type(searchInput, "routing");
  expect(createFork).toBeDisabled();
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("get_fork_points", {
      sessionId: "ses_v2",
      beforeSeq: null,
      query: "routing",
    }),
  );
  expect(await within(dialog).findByText("Fix routing regression")).toBeInTheDocument();
  expect(within(dialog).queryByText("Second prompt")).not.toBeInTheDocument();
  expect(invoke.mock.calls.filter(([command]) => command === "fork_session")).toHaveLength(0);

  await userEvent.click(within(dialog).getByRole("button", { name: "Load older messages" }));
  expect(invoke).toHaveBeenCalledWith("get_fork_points", {
    sessionId: "ses_v2",
    beforeSeq: 7,
    query: "routing",
  });

  const olderRow = await within(dialog).findByRole("button", { name: /Initial routing plan/ });
  const actionButtons = within(dialog).getAllByRole("button");
  expect(actionButtons[0]).toHaveTextContent("Full fork");

  await userEvent.click(olderRow);
  expect(olderRow).toHaveAttribute("aria-pressed", "true");
  expect(invoke.mock.calls.filter(([command]) => command === "fork_session")).toHaveLength(0);
  await userEvent.click(createFork);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("fork_session", {
      sessionId: "ses_v2",
      beforeMessageId: "msg_match_1",
    }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("database locked");
  expect(invoke.mock.calls.filter(([command]) => command === "fork_session")).toHaveLength(1);
});
