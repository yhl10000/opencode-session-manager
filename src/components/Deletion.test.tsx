import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { catalog, session, v2Catalog } from "../test/fixtures";

const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();
beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command) => {
    if (command === "get_catalog") return catalog;
    if (command === "delete_sessions")
      return {
        catalog: { ...catalog, projects: [catalog.projects[0]], sessions: [catalog.sessions[1]] },
        deletedIds: ["ses_a"],
        errors: [],
      };
    throw new Error("Unexpected command");
  });
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: { invoke: (command: string, args: Record<string, unknown>) => invoke(command, args) },
  });
});

it("cancels session deletion without calling native delete", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete session Fix routing" }));

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Select Fix routing" })).toBeInTheDocument();
});

it("cancels project deletion without calling native delete", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete project Alpha" }));

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Select Fix routing" })).toBeInTheDocument();
});

it("deletes only the confirmed session and removes its final empty group", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete session Fix routing" }));
  expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("delete_sessions", { sessionIds: ["ses_a"] }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Alpha" })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "Select Build parser" })).toBeInTheDocument();
});

it("confirms all directory sessions including unloaded and filtered sessions", async () => {
  const sessions = Array.from({ length: 45 }, (_, i) =>
    session({ id: `ses_a${i}`, title: i === 0 ? "Matching" : "Other", updatedAt: i }),
  );
  invoke.mockResolvedValue({ ...catalog, sessions });
  render(<App />);
  await screen.findByRole("button", { name: "Delete project Alpha" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Matching" } });
  fireEvent.click(screen.getByRole("button", { name: "Delete project Alpha" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("45 sessions");
  invoke.mockResolvedValue({
    catalog: { ...catalog, projects: [], sessions: [] },
    deletedIds: sessions.map((s) => s.id),
    errors: [],
  });

  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("delete_sessions", {
      sessionIds: sessions.map((s) => s.id),
    }),
  );
});

it("deletes a parent and its hidden descendants only after explicit confirmation", async () => {
  const grandchild = session({ id: "ses_grandchild", parentId: "ses_v2_child" });
  const unrelated = session({ id: "ses_unrelated" });
  const before = { ...v2Catalog, sessions: [grandchild, ...v2Catalog.sessions, unrelated] };
  invoke.mockResolvedValue(before);
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: "Delete session Untitled session" }));

  expect(screen.getByRole("dialog")).toHaveTextContent("Permanently delete 3 sessions");
  expect(screen.getByRole("dialog")).toHaveTextContent("This also deletes 2 child sessions");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Delete session Untitled session" }));
  invoke.mockResolvedValue({
    catalog: { ...before, sessions: [unrelated] },
    deletedIds: ["ses_grandchild", "ses_v2_child", "ses_v2"],
    errors: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Delete session and children" }));

  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("delete_sessions", {
      sessionIds: ["ses_v2", "ses_v2_child", "ses_grandchild"],
    }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("reports deletion failure without hiding the session", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete session Fix routing" }));
  invoke.mockRejectedValue(new Error("Deletion refused: child sessions"));

  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("child sessions");
  expect(screen.getByRole("button", { name: "Select Fix routing" })).toBeInTheDocument();
});

it("retries only sessions remaining after a partial project deletion", async () => {
  const sessions = [
    session({ id: "first", title: "First session" }),
    session({ id: "second", title: "Second session" }),
  ];
  invoke.mockResolvedValue({ ...catalog, sessions });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete project Alpha" }));
  let deleteCalls = 0;
  invoke.mockImplementation(async (command) => {
    if (command === "get_catalog") return { ...catalog, sessions };
    if (command === "delete_sessions") {
      deleteCalls++;
      return deleteCalls === 1
        ? {
            catalog: { ...catalog, sessions: [sessions[1]] },
            deletedIds: ["first"],
            errors: ["Deletion refused: session is still active"],
          }
        : {
            catalog: { ...catalog, projects: [catalog.projects[1]], sessions: [] },
            deletedIds: ["second"],
            errors: [],
          };
    }
    throw new Error(`Unexpected test command: ${command}`);
  });

  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("session is still active");
  expect(screen.getByRole("dialog")).toHaveTextContent("1 sessions");
  expect(screen.queryByRole("button", { name: "Select First session" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Second session" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

  await waitFor(() =>
    expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toEqual([
      ["delete_sessions", { sessionIds: ["first", "second"] }],
      ["delete_sessions", { sessionIds: ["second"] }],
    ]),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("discloses and deletes hidden V2 child sessions with their project", async () => {
  invoke.mockResolvedValue(v2Catalog);
  render(<App />);
  await screen.findByRole("button", { name: "Select Untitled session" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Alpha" } });

  fireEvent.click(screen.getByRole("button", { name: "Delete project Alpha" }));

  expect(screen.getByRole("dialog")).toHaveTextContent("2 sessions");
  expect(screen.getByRole("dialog")).toHaveTextContent("1 hidden child sessions");
  invoke.mockResolvedValue({
    catalog: { ...catalog, projects: [], sessions: [] },
    deletedIds: ["ses_v2", "ses_v2_child"],
    errors: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("delete_sessions", {
      sessionIds: ["ses_v2", "ses_v2_child"],
    }),
  );
});

it("returns keyboard focus to confirmation when an outside control receives focus", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete session Fix routing" }));
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

  screen.getByRole("searchbox").focus();

  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
});

it("discloses children hidden by search even when child visibility is enabled", async () => {
  localStorage.setItem(
    "opencode-session-manager.preferences",
    JSON.stringify({ sort: "activity", collapsed: [], showChildSessions: true }),
  );
  invoke.mockResolvedValue({
    ...catalog,
    sessions: [session(), session({ id: "child", title: "Other", parentId: "ses_a" })],
  });
  render(<App />);
  await screen.findByRole("button", { name: "Select Fix routing" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Fix routing" } });

  fireEvent.click(screen.getByRole("button", { name: "Delete project Alpha" }));

  expect(screen.getByRole("dialog")).toHaveTextContent("1 hidden child sessions");
});

const crossDirectoryCatalog = {
  ...catalog,
  sessions: [
    ...catalog.sessions,
    session({
      id: "child",
      parentId: "ses_a",
      projectId: "b",
      directory: "Q:\\beta",
      title: "External child",
    }),
    session({
      id: "grandchild",
      parentId: "child",
      projectId: "b",
      directory: "Q:\\beta",
      title: "External grandchild",
    }),
  ],
};

it("reviews cross-directory descendants before confirming the exact cascade", async () => {
  invoke.mockResolvedValue(crossDirectoryCatalog);
  render(<App />);
  const open = await screen.findByRole("button", { name: "Delete project Alpha" });
  const review = () => {
    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name: "Review deletion scope" }));
  };

  review();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Q:\\beta")).toBeInTheDocument();
  expect(dialog.getByText("External child")).toBeInTheDocument();
  expect(dialog.getByText("External grandchild")).toBeInTheDocument();
  expect(dialog.getByText(/permanently delete 3 sessions/i)).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalledWith("delete_sessions", expect.anything());
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalledWith("delete_sessions", expect.anything());

  review();
  invoke.mockResolvedValue({
    catalog: { ...catalog, sessions: [catalog.sessions[1]] },
    deletedIds: ["grandchild", "child", "ses_a"],
    errors: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm cascade deletion" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(invoke.mock.calls.filter(([command]) => command === "delete_sessions")).toEqual([
    ["delete_sessions", { sessionIds: ["ses_a", "child", "grandchild"] }],
  ]);
});

it("requires a fresh review when a new descendant appears", async () => {
  invoke.mockResolvedValue(crossDirectoryCatalog);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete project Alpha" }));
  fireEvent.click(screen.getByRole("button", { name: "Review deletion scope" }));
  invoke.mockResolvedValue({
    ...crossDirectoryCatalog,
    sessions: [
      ...crossDirectoryCatalog.sessions,
      session({ id: "new-child", parentId: "grandchild" }),
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh sessions" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/scope changed/i);
  expect(screen.getByRole("button", { name: "Confirm cascade deletion" })).toBeDisabled();
  expect(invoke).not.toHaveBeenCalledWith("delete_sessions", expect.anything());
});

it("clears a deleted selection rather than restoring it when a later catalog contains the ID", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Select Fix routing" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete session Fix routing" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Select Fix routing" })).not.toBeInTheDocument(),
  );
  invoke.mockResolvedValue(catalog);

  fireEvent.click(screen.getByRole("button", { name: "Refresh sessions" }));

  expect(await screen.findByRole("button", { name: "Select Fix routing" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
