import { ChevronDown, ChevronRight, Folder, FolderOpen, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useActivityClock } from "../hooks/useActivityClock";
import { useExplorerView } from "../hooks/useExplorerView";
import { useLocale } from "../i18n/locale";
import { isExpanded, loadMore, PAGE_SIZE } from "../lib/catalog";
import type { Catalog } from "../lib/types";
import type { DeleteRequest } from "./DeleteDialog";
import { ExplorerToolbar } from "./ExplorerToolbar";
import type { MenuPosition } from "./SessionMenu";
import { SessionRow } from "./SessionRow";
import { StatePanel } from "./StatePanel";

type Props = {
  readonly catalog: Catalog;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onLaunch: (id: string) => void;
  readonly onMenu: (position: MenuPosition) => void;
  readonly onOpenProject?: (sessionId: string) => void;
  readonly onNewSession?: (sessionId: string) => void;
  readonly opening?: boolean;
  readonly onDelete?: (request: DeleteRequest) => void;
  readonly deleting?: boolean;
  readonly onHideChildren?: () => void;
  readonly onCountsChange?: (counts: {
    readonly projects: number;
    readonly sessions: number;
  }) => void;
};
export function Explorer({
  catalog,
  selectedId,
  onSelect,
  onLaunch,
  onMenu,
  onOpenProject,
  onNewSession,
  opening,
  onDelete,
  deleting,
  onHideChildren,
  onCountsChange,
}: Props) {
  const { t, number } = useLocale();
  const view = useExplorerView(catalog);
  const now = useActivityClock(catalog.sessions);
  const { preferences, query, setQuery, groups, update, togglePin, count } = view;
  const [pages, setPages] = useState<Readonly<Record<string, number>>>({});
  useEffect(() => {
    onCountsChange?.({ projects: groups.length, sessions: count });
  }, [onCountsChange, groups.length, count]);
  useEffect(() => {
    if (!preferences.showChildSessions) onHideChildren?.();
  }, [preferences.showChildSessions, onHideChildren]);
  return (
    <aside className="explorer" aria-label={t("explorer")}>
      <ExplorerToolbar catalog={catalog} view={view} />
      <div className="explorer-scroll">
        {groups.map(({ project, sessions }) => {
          const expanded = isExpanded(project.id, preferences.collapsed, query);
          const firstSession = sessions[0];
          const visible = pages[project.id] ?? PAGE_SIZE;
          const remaining = Math.max(0, sessions.length - visible);
          return (
            <section className="project-group" key={project.id} aria-label={project.name}>
              <div className="project-heading">
                <button
                  type="button"
                  className="project-header"
                  aria-expanded={expanded}
                  aria-controls={`group-${project.id}`}
                  disabled={Boolean(query.trim())}
                  onClick={() =>
                    update({
                      ...preferences,
                      collapsed: expanded
                        ? [...preferences.collapsed, project.id]
                        : preferences.collapsed.filter((id) => id !== project.id),
                    })
                  }
                >
                  {expanded ? (
                    <ChevronDown aria-hidden="true" />
                  ) : (
                    <ChevronRight aria-hidden="true" />
                  )}
                  <Folder aria-hidden="true" />
                  <span className="project-label">
                    <strong title={project.name}>{project.name || t("unnamedProject")}</strong>
                    <span className="mono" title={project.path}>
                      {project.path || t("pathUnavailable")}
                    </span>
                  </span>
                  <span className="count">{number(sessions.length)}</span>
                </button>
                {onOpenProject && firstSession && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t("openProjectFolder", {
                      name: project.name || t("unnamedProject"),
                    })}
                    title={t("openDirectory")}
                    disabled={opening}
                    onClick={() => onOpenProject(firstSession.id)}
                  >
                    <FolderOpen aria-hidden="true" />
                  </button>
                )}
                {onNewSession && firstSession && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t("newSessionInProject", {
                      name: project.name || t("unnamedProject"),
                    })}
                    title={t("newSession")}
                    disabled={opening}
                    onClick={() => onNewSession(firstSession.id)}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                )}
                {onDelete && (
                  <button
                    type="button"
                    className="icon-button row-delete"
                    aria-label={t("deleteProject", { name: project.name || t("unnamedProject") })}
                    title={t("deleteProjectHint")}
                    disabled={deleting}
                    onClick={() =>
                      onDelete({
                        label: project.name,
                        path: project.path,
                        ids: catalog.sessions
                          .filter((session) => session.projectId === project.id)
                          .map((session) => session.id),
                        hiddenChildCount: catalog.sessions.filter(
                          (session) =>
                            session.projectId === project.id &&
                            session.parentId !== null &&
                            (!expanded ||
                              !sessions.slice(0, visible).some((item) => item.id === session.id)),
                        ).length,
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                )}
              </div>
              {expanded && (
                <div id={`group-${project.id}`} className="project-sessions">
                  {sessions.slice(0, visible).map((session) => (
                    <SessionRow
                      key={session.id}
                      session={session}
                      now={now}
                      selected={session.id === selectedId}
                      onSelect={onSelect}
                      onLaunch={onLaunch}
                      onMenu={onMenu}
                      pinned={preferences.pinnedSessionIds.includes(session.id)}
                      onTogglePin={togglePin}
                      deleting={deleting}
                      onDelete={
                        onDelete
                          ? () =>
                              onDelete({
                                label: session.title,
                                path: session.directory,
                                ids: [session.id],
                              })
                          : undefined
                      }
                    />
                  ))}
                  {sessions.length === 0 && <p className="group-empty">{t("emptyProject")}</p>}
                  {remaining > 0 && (
                    <button
                      type="button"
                      className="load-more"
                      onClick={() => setPages((current) => loadMore(current, project.id))}
                    >
                      {t("loadMore", { count: number(Math.min(PAGE_SIZE, remaining)) })}{" "}
                      <span>{t("remaining", { count: number(remaining) })}</span>
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
        {groups.length === 0 && (
          <StatePanel
            kind="search"
            title={t("noMatches")}
            action={
              <button type="button" onClick={() => setQuery("")}>
                {t("clearSearch")}
              </button>
            }
          >
            {t("searchExplanation")}
          </StatePanel>
        )}
      </div>
      <div className="explorer-hint">
        {t("doubleClick")} <span>{t("rightClick")}</span>
      </div>
    </aside>
  );
}
