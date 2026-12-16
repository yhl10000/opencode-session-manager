import type { Catalog, Project, SessionSummary, SortOrder } from "./types";

export type SessionTreeNode = {
  readonly session: SessionSummary;
  readonly children: readonly SessionTreeNode[];
};

export type ProjectGroup = {
  readonly project: Project;
  readonly sessions: readonly SessionSummary[];
  readonly tree: readonly SessionTreeNode[];
  readonly latestActivity: number;
};
export const PAGE_SIZE = 20;

export type CatalogView = {
  readonly sort: SortOrder;
  readonly query: string;
  readonly showChildSessions: boolean;
  readonly pinnedSessionIds: readonly string[];
};

function buildTree(
  all: readonly SessionSummary[],
  compare: (left: SessionSummary, right: SessionSummary) => number,
  matches: (session: SessionSummary) => boolean,
  filterBySearch: boolean,
): readonly SessionTreeNode[] {
  const byId = new Map<string, SessionSummary>();
  for (const session of all) byId.set(session.id, session);

  const childrenByParent = new Map<string, SessionSummary[]>();
  const roots: SessionSummary[] = [];
  for (const session of all) {
    if (
      session.parentId !== null &&
      session.parentId !== session.id &&
      byId.has(session.parentId)
    ) {
      const siblings = childrenByParent.get(session.parentId) ?? [];
      siblings.push(session);
      childrenByParent.set(session.parentId, siblings);
    } else {
      roots.push(session);
    }
  }

  const visited = new Set<string>();
  const buildNode = (session: SessionSummary): SessionTreeNode => {
    visited.add(session.id);
    const rawChildren = [...(childrenByParent.get(session.id) ?? [])].sort(compare);
    const children: SessionTreeNode[] = [];
    for (const child of rawChildren) {
      if (!visited.has(child.id)) children.push(buildNode(child));
    }
    return { session, children };
  };

  roots.sort(compare);
  const fullTree: SessionTreeNode[] = [];
  for (const root of roots) {
    if (!visited.has(root.id)) fullTree.push(buildNode(root));
  }

  // Promote any remaining sessions (pure parentId cycles) as roots so none are lost.
  if (visited.size < all.length) {
    for (const session of [...all].sort(compare)) {
      if (!visited.has(session.id)) fullTree.push(buildNode(session));
    }
    fullTree.sort((left, right) => compare(left.session, right.session));
  }

  if (!filterBySearch) return fullTree;

  const prune = (node: SessionTreeNode): SessionTreeNode | null => {
    const children = node.children
      .map(prune)
      .filter((child): child is SessionTreeNode => child !== null);
    if (matches(node.session) || children.length > 0) return { session: node.session, children };
    return null;
  };
  return fullTree.map(prune).filter((node): node is SessionTreeNode => node !== null);
}

function flattenTree(
  nodes: readonly SessionTreeNode[],
  out: SessionSummary[] = [],
): SessionSummary[] {
  for (const node of nodes) {
    out.push(node.session);
    if (node.children.length > 0) flattenTree(node.children, out);
  }
  return out;
}

export function buildGroups(catalog: Catalog, view: CatalogView): readonly ProjectGroup[] {
  const terms = view.query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const pinned = new Set(view.pinnedSessionIds);
  const compare = (left: SessionSummary, right: SessionSummary) =>
    Number(pinned.has(right.id)) - Number(pinned.has(left.id)) ||
    right.updatedAt - left.updatedAt ||
    left.id.localeCompare(right.id);
  const grouped = new Map<string, SessionSummary[]>();
  for (const session of catalog.sessions) {
    if (!view.showChildSessions && session.parentId !== null) continue;
    const bucket = grouped.get(session.projectId) ?? [];
    bucket.push(session);
    grouped.set(session.projectId, bucket);
  }
  const groups = catalog.projects
    .map((project) => {
      const all = grouped.get(project.id) ?? [];
      const projectText = `${project.name} ${project.path} ${project.id}`.toLocaleLowerCase();
      const matches = (session: SessionSummary) => {
        const haystack =
          `${projectText} ${session.title} ${session.id} ${session.directory} ${session.model ?? ""} ${session.provider ?? ""}`.toLocaleLowerCase();
        return terms.every((term) => haystack.includes(term));
      };
      const tree = view.showChildSessions
        ? buildTree(all, compare, matches, terms.length > 0)
        : all
            .filter(matches)
            .sort(compare)
            .map((session) => ({ session, children: [] as readonly SessionTreeNode[] }));
      const sessions = flattenTree(tree);
      return {
        project,
        sessions,
        tree,
        latestActivity: sessions.reduce(
          (latest, session) => Math.max(latest, session.updatedAt),
          0,
        ),
      };
    })
    .filter((group) => group.sessions.length > 0);
  return groups.sort(
    (left, right) =>
      (view.sort === "activity"
        ? right.latestActivity - left.latestActivity
        : left.project.name.localeCompare(right.project.name)) ||
      left.project.id.localeCompare(right.project.id),
  );
}

export function isExpanded(
  projectId: string,
  collapsed: readonly string[],
  query: string,
): boolean {
  return query.trim().length > 0 || !collapsed.includes(projectId);
}

export function loadMore(
  pages: Readonly<Record<string, number>>,
  projectId: string,
): Readonly<Record<string, number>> {
  return { ...pages, [projectId]: (pages[projectId] ?? PAGE_SIZE) + PAGE_SIZE };
}
