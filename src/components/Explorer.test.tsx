import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { catalog, session } from "../test/fixtures";
import { Explorer } from "./Explorer";

it("collapses every group while retaining selection and loaded pages", () => {
  const input = {
    ...catalog,
    sessions: [
      ...Array.from({ length: 45 }, (_, index) =>
        session({ id: `ses_a${index}`, title: `Alpha ${index}`, updatedAt: index }),
      ),
      session({ id: "ses_b", projectId: "b", title: "Beta session" }),
    ],
  };
  const onSelect = vi.fn();
  render(
    <Explorer
      catalog={input}
      selectedId="ses_a44"
      onSelect={onSelect}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Load 20 more/ }));

  fireEvent.click(screen.getByRole("button", { name: "Collapse all projects" }));

  expect(screen.queryByRole("button", { name: /Select / })).not.toBeInTheDocument();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("region", { name: "Alpha" })).getByRole("button"));
  expect(screen.getAllByRole("button", { name: /Select Alpha/ })).toHaveLength(40);
  expect(screen.getByRole("button", { name: "Select Alpha 44" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.queryByRole("button", { name: "Select Beta session" })).not.toBeInTheDocument();
});

it("keeps search results expanded and restores collapse-all after clearing search", () => {
  render(
    <Explorer
      catalog={catalog}
      selectedId={null}
      onSelect={vi.fn()}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse all projects" }));

  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "alpha" } });

  expect(screen.getByRole("button", { name: "Collapse all projects" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Select Fix routing" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.queryByRole("button", { name: /Select / })).not.toBeInTheDocument();
});

it("expands all groups after collapse while preserving loaded pages", () => {
  render(
    <Explorer
      catalog={catalog}
      selectedId={null}
      onSelect={vi.fn()}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse all projects" }));

  fireEvent.click(screen.getByRole("button", { name: "Expand all projects" }));

  expect(screen.getAllByRole("button", { name: /Select / })).toHaveLength(2);
});

it("opens the project's directory while the project is collapsed and without selecting a session", () => {
  const onOpenProject = vi.fn();
  const onSelect = vi.fn();
  render(
    <Explorer
      catalog={catalog}
      selectedId={null}
      onSelect={onSelect}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
      onOpenProject={onOpenProject}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse all projects" }));
  fireEvent.click(screen.getByRole("button", { name: "Open project folder Alpha" }));
  expect(onOpenProject).toHaveBeenCalledWith("ses_a");
  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Select Fix routing" })).not.toBeInTheDocument();
});

it("shows nested parent-child-grandchild tree when Show child sessions is checked and supports branch collapse/re-check", () => {
  const input = {
    ...catalog,
    sessions: [
      session({ id: "root", title: "Root session", updatedAt: 1 }),
      session({ id: "child", title: "Child session", parentId: "root", updatedAt: 2 }),
      session({ id: "grandchild", title: "Grandchild session", parentId: "child", updatedAt: 3 }),
      session({ id: "other", title: "Other root", updatedAt: 4 }),
    ],
  };
  render(
    <Explorer
      catalog={input}
      selectedId={null}
      onSelect={vi.fn()}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
    />,
  );

  // Unchecked by default: only roots visible
  expect(screen.getByRole("button", { name: "Select Root session" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Select Child session" })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Select Grandchild session" }),
  ).not.toBeInTheDocument();

  // Check Show child sessions: nested hierarchy auto-expands
  const toggle = screen.getByRole("checkbox", { name: "Show child sessions" });
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Select Child session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Grandchild session" })).toBeInTheDocument();

  // Child is rendered inside root's branch container, grandchild inside child's branch container
  const rootBranch = document.getElementById("branch-root");
  const childBranch = document.getElementById("branch-child");
  expect(rootBranch).not.toBeNull();
  expect(childBranch).not.toBeNull();
  expect(
    within(rootBranch as HTMLElement).getByRole("button", { name: "Select Child session" }),
  ).toBeInTheDocument();
  expect(
    within(childBranch as HTMLElement).getByRole("button", { name: "Select Grandchild session" }),
  ).toBeInTheDocument();

  // Collapse child branch separately: hides grandchild, keeps child
  fireEvent.click(
    screen.getByRole("button", { name: "Collapse child sessions for Child session" }),
  );
  expect(screen.getByRole("button", { name: "Select Child session" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Select Grandchild session" }),
  ).not.toBeInTheDocument();

  // Collapse root branch: hides child too
  fireEvent.click(screen.getByRole("button", { name: "Collapse child sessions for Root session" }));
  expect(screen.queryByRole("button", { name: "Select Child session" })).not.toBeInTheDocument();

  // Uncheck and recheck Show child sessions: auto-expands all branches again
  fireEvent.click(toggle);
  expect(screen.queryByRole("button", { name: "Select Child session" })).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Select Child session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Grandchild session" })).toBeInTheDocument();
});

it("keeps ancestors visible and expanded when search matches a descendant, then restores collapse on clear", () => {
  const input = {
    ...catalog,
    sessions: [
      session({ id: "root", title: "Root session", updatedAt: 1 }),
      session({ id: "child", title: "Child session", parentId: "root", updatedAt: 2 }),
      session({ id: "grandchild", title: "Needle leaf", parentId: "child", updatedAt: 3 }),
    ],
  };
  render(
    <Explorer
      catalog={input}
      selectedId={null}
      onSelect={vi.fn()}
      onLaunch={vi.fn()}
      onMenu={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Show child sessions" }));
  fireEvent.click(screen.getByRole("button", { name: "Collapse child sessions for Root session" }));
  expect(screen.queryByRole("button", { name: "Select Needle leaf" })).not.toBeInTheDocument();

  // Search matches descendant -> ancestors stay visible and expanded
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Needle" } });
  expect(screen.getByRole("button", { name: "Select Root session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Child session" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select Needle leaf" })).toBeInTheDocument();

  // Clearing search restores previous collapsed state
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByRole("button", { name: "Select Root session" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Select Child session" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Select Needle leaf" })).not.toBeInTheDocument();
});
