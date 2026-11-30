import { Activity, CircleAlert, Copy, Plus, Server, Trash2 } from "lucide-react";
import { type CSSProperties, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { useActions } from "../hooks/useActions";
import { useLocale } from "../i18n/locale";
import {
  type MonitorEndpoint,
  type MonitorUpdate,
  startMonitor,
  stopMonitor,
} from "../lib/monitorApi";

const ENDPOINTS_KEY = "opencode-session-manager.monitor-endpoints";
const activityMessages = {
  executionStarted: "activityExecutionStarted",
  executionEnded: "activityExecutionEnded",
  retryScheduled: "activityRetryScheduled",
  modelStep: "activityModelStep",
  toolPreparing: "activityToolPreparing",
  toolRunning: "activityToolRunning",
  toolEnded: "activityToolEnded",
} as const;
type InstanceData = MonitorUpdate;
type LiveSession = MonitorUpdate["sessions"][number];
type SelectedSession = { readonly instanceId: string; readonly sessionId: string };
type SelectedLiveSession = { readonly instanceId: string; readonly session: LiveSession };
type LiveActions = Pick<ReturnType<typeof useActions>, "perform" | "pending">;

function appendGroup<K, T>(groups: Map<K, T[]>, key: K, value: T): void {
  const items = groups.get(key);
  if (items) items.push(value);
  else groups.set(key, [value]);
}

export function isSafeMonitorEndpoint(value: string): boolean {
  try {
    const input = value.trim();
    const match = input.match(/^http:\/\/(\[[0-9a-f:.]+\]|(?:\d{1,3}\.){3}\d{1,3}):(\d+)\/?$/i);
    if (!match?.[1] || !match[2]) return false;
    const url = new URL(input);
    const rawHost = match[1].replace(/^\[|\]$/g, "").toLowerCase();
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const ipv4 = rawHost.split(".");
    const isLoopbackV4 =
      ipv4.length === 4 &&
      ipv4[0] === "127" &&
      ipv4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
    const port = Number(match[2]);
    return (
      url.protocol === "http:" &&
      ((match[1].startsWith("[") && host === "::1") || isLoopbackV4) &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      url.port !== "" &&
      port !== 80 &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      url.pathname === "/"
    );
  } catch {
    return false;
  }
}

function readEndpoints(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ENDPOINTS_KEY) ?? "[]");
    return Array.isArray(value)
      ? [
          ...new Set(
            value.filter(
              (url): url is string => typeof url === "string" && isSafeMonitorEndpoint(url),
            ),
          ),
        ]
      : [];
  } catch {
    return [];
  }
}

function timeLabel(value: number | null, locale: string, unknown: string): string {
  if (value === null || !Number.isFinite(value)) return unknown;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(value);
}

function sessionMatches(session: LiveSession, search: string): boolean {
  if (!search) return true;
  return [
    session.title,
    session.id,
    session.directory,
    session.projectId,
    session.worktree,
    session.agent,
    session.model,
    session.provider,
    session.status,
    session.tool,
    session.activity,
  ].some((value) => value?.toLocaleLowerCase().includes(search));
}

export function LiveMonitor({
  desktop,
  actions,
}: {
  readonly desktop: boolean;
  readonly actions: LiveActions;
}) {
  const { t, locale } = useLocale();
  const [endpoints, setEndpoints] = useState(readEndpoints);
  const [urlDraft, setUrlDraft] = useState("");
  const [passwordDraft, setPasswordDraft] = useState("");
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [endpointError, setEndpointError] = useState(false);
  const [connectionError, setConnectionError] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [instances, setInstances] = useState<Record<string, InstanceData>>({});
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sort, setSort] = useState<"activity" | "title">("activity");
  const [selected, setSelected] = useState<SelectedSession | null>(null);
  const sequence = useRef(0);
  const handle = useRef<{ readonly id: number; readonly sequence: number } | null>(null);
  const passwordsRef = useRef(passwords);
  passwordsRef.current = passwords;

  useEffect(() => {
    try {
      localStorage.setItem(ENDPOINTS_KEY, JSON.stringify(endpoints));
    } catch {
      setEndpointError(true);
    }
  }, [endpoints]);

  useEffect(() => {
    if (!desktop) return;
    const currentSequence = ++sequence.current;
    setConnectionError(false);
    setConnecting(true);
    setInstances({});
    setSelected(null);
    const config: MonitorEndpoint[] = endpoints.map((url) =>
      passwords[url] ? { url, password: passwords[url] } : { url },
    );
    void startMonitor(config, (update) => {
      if (sequence.current === currentSequence)
        setInstances((current) => ({ ...current, [update.instance.id]: update }));
    })
      .then((id) => {
        if (sequence.current !== currentSequence) {
          void stopMonitor(id).catch(() => undefined);
          return;
        }
        handle.current = { id, sequence: currentSequence };
        setConnecting(false);
      })
      .catch(() => {
        if (sequence.current === currentSequence) {
          setConnecting(false);
          setConnectionError(true);
        }
      });
    return () => {
      if (sequence.current === currentSequence) sequence.current += 1;
      const active = handle.current;
      if (active?.sequence === currentSequence) {
        handle.current = null;
        void stopMonitor(active.id).catch(() => undefined);
      }
    };
  }, [desktop, endpoints, passwords]);

  useEffect(
    () => () => {
      for (const key of Object.keys(passwordsRef.current)) delete passwordsRef.current[key];
    },
    [],
  );

  function addEndpoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = urlDraft.trim();
    if (!isSafeMonitorEndpoint(value)) {
      setEndpointError(true);
      return;
    }
    setEndpointError(false);
    setEndpoints((current) => (current.includes(value) ? current : [...current, value]));
    if (passwordDraft) setPasswords((current) => ({ ...current, [value]: passwordDraft }));
    setUrlDraft("");
    setPasswordDraft("");
  }

  function removeEndpoint(url: string) {
    setEndpoints((current) => current.filter((value) => value !== url));
    setPasswords((current) => {
      const next = { ...current };
      delete next[url];
      return next;
    });
  }

  const records = useMemo(
    () =>
      Object.values(instances).flatMap(({ instance, sessions }) =>
        sessions.map((session) => ({ instance, session })),
      ),
    [instances],
  );
  const copies = useMemo(() => {
    const result = new Map<string, Set<string>>();
    for (const { instance, session } of records) {
      const sourceIds = result.get(session.id) ?? new Set<string>();
      sourceIds.add(instance.id);
      result.set(session.id, sourceIds);
    }
    return result;
  }, [records]);
  const countSessions = (status: LiveSession["status"] | "running") =>
    new Set(
      records
        .filter(({ session }) =>
          status === "running"
            ? session.status === "running" || session.status === "busy"
            : session.status === status,
        )
        .map(({ session }) => session.id),
    ).size;
  const activeInstances = Object.values(instances).filter(
    ({ instance }) => instance.state === "online" || instance.state === "connecting",
  ).length;
  const searchTerm = search.trim().toLocaleLowerCase();
  const selectedSession = selected
    ? instances[selected.instanceId]?.sessions.find((session) => session.id === selected.sessionId)
    : undefined;
  const selectSession = (instanceId: string, session: LiveSession) =>
    setSelected({ instanceId, sessionId: session.id });

  return (
    <section className="live-monitor" aria-labelledby="live-monitor-title">
      <header className="live-heading">
        <div>
          <span className="live-eyebrow">
            <Activity aria-hidden="true" /> {t("monitorTab")}
          </span>
          <h1 id="live-monitor-title">{t("liveTitle")}</h1>
          <p>{t("liveDescription")}</p>
        </div>
        <div className="live-counts" aria-live="polite">
          <div className="live-count live-count-primary">
            <strong>{copies.size}</strong>
            <span>{t("totalLive")}</span>
          </div>
          <div className="live-count">
            <strong>{countSessions("running")}</strong>
            <span>{t("runningCount")}</span>
          </div>
          <div className="live-count">
            <strong>{countSessions("retry")}</strong>
            <span>{t("retryCount")}</span>
          </div>
          <div className="live-count">
            <strong>{countSessions("idle")}</strong>
            <span>{t("idleCount")}</span>
          </div>
          <div className="live-count">
            <strong>{activeInstances}</strong>
            <span>{t("activeInstances")}</span>
          </div>
        </div>
      </header>

      <details className="monitor-settings" aria-label={t("endpointTitle")} open>
        <summary>
          <Server aria-hidden="true" />
          <span>{t("endpointTitle")}</span>
          <small>{t("endpointHelp")}</small>
        </summary>
        <div className="monitor-settings-body">
          <form className="endpoint-form" onSubmit={addEndpoint}>
            <label>
              <span>{t("serverUrl")}</span>
              <input
                aria-label={t("serverUrl")}
                value={urlDraft}
                onChange={(event) => setUrlDraft(event.target.value)}
                placeholder="http://127.0.0.1:4096"
                autoComplete="url"
              />
            </label>
            <label>
              <span>{t("passwordOptional")}</span>
              <input
                aria-label={t("passwordOptional")}
                type="password"
                value={passwordDraft}
                onChange={(event) => setPasswordDraft(event.target.value)}
                autoComplete="new-password"
              />
            </label>
            <button type="submit">
              <Plus aria-hidden="true" />
              {t("addServer")}
            </button>
          </form>
          {endpointError && (
            <p className="monitor-error" role="alert">
              {endpoints.length > 0 && !urlDraft ? t("endpointSaveError") : t("loopbackError")}
            </p>
          )}
          <ul className="endpoint-list">
            {endpoints.map((url) => (
              <li key={url}>
                <span className="mono">{url}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("removeServer", { url })}
                  onClick={() => removeEndpoint(url)}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {!desktop && <p className="monitor-note">{t("monitorUnavailable")}</p>}
          {connectionError && (
            <p className="monitor-error" role="alert">
              <CircleAlert aria-hidden="true" />
              {t("monitorConnectionError")}
            </p>
          )}
          <div className="endpoint-actions">
            {connecting ? (
              <span className="monitor-note">{t("connecting")}</span>
            ) : (
              <span className="monitor-note">{t("monitorListening")}</span>
            )}
            {!endpoints.length && <span className="monitor-note">{t("noEndpoints")}</span>}
          </div>
        </div>
      </details>

      <div className="live-toolbar">
        <label className="live-search">
          <span>{t("searchLive")}</span>
          <input
            type="search"
            aria-label={t("searchLive")}
            placeholder={t("searchLivePlaceholder")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label>
          <span>{t("filterStatus")}</span>
          <select
            aria-label={t("filterStatus")}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="">{t("allStatuses")}</option>
            <option value="busy">{t("statusBusy")}</option>
            <option value="retry">{t("statusRetry")}</option>
            <option value="running">{t("statusRunning")}</option>
            <option value="idle">{t("statusIdle")}</option>
            <option value="unknown">{t("statusUnknown")}</option>
          </select>
        </label>
        <label>
          <span>{t("sortLive")}</span>
          <select
            aria-label={t("sortLive")}
            value={sort}
            onChange={(event) => setSort(event.target.value as "activity" | "title")}
          >
            <option value="activity">{t("sortLatest")}</option>
            <option value="title">{t("sortTitle")}</option>
          </select>
        </label>
      </div>

      <div className="live-layout">
        <section className="live-tree" aria-label={t("liveSessions")}>
          {!Object.keys(instances).length ? (
            <div className="live-empty">
              <Activity aria-hidden="true" />
              <h2>{t("liveEmpty")}</h2>
              <p>{t("liveEmptyHelp")}</p>
            </div>
          ) : (
            Object.values(instances).map(({ instance, sessions }) => (
              <InstanceTree
                key={instance.id}
                data={{ instance, sessions }}
                sessions={sessions}
                locale={locale}
                search={searchTerm}
                statusFilter={statusFilter}
                sort={sort}
                selected={selected?.instanceId === instance.id ? selected.sessionId : null}
                copies={copies}
                onSelect={selectSession}
              />
            ))
          )}
          {records.length > 0 &&
            !records.some(
              ({ session }) =>
                (statusFilter === "" || session.status === statusFilter) &&
                sessionMatches(session, searchTerm),
            ) && <p className="live-empty-filter">{t("noFilteredSessions")}</p>}
        </section>
        {selected && selectedSession ? (
          <LiveDetails
            selected={{ instanceId: selected.instanceId, session: selectedSession }}
            instance={instances[selected.instanceId]?.instance}
            actions={actions}
            locale={locale}
          />
        ) : (
          <section
            className="live-details live-details-empty"
            aria-label={t("selectedLiveSession")}
          >
            <Activity aria-hidden="true" />
            <p>{records.length ? t("selectExplanation") : t("liveEmptyHelp")}</p>
          </section>
        )}
      </div>
    </section>
  );
}

function InstanceTree({
  data,
  sessions,
  locale,
  search,
  statusFilter,
  sort,
  selected,
  copies,
  onSelect,
}: {
  readonly data: InstanceData;
  readonly sessions: readonly LiveSession[];
  readonly locale: string;
  readonly search: string;
  readonly statusFilter: string;
  readonly sort: "activity" | "title";
  readonly selected: string | null;
  readonly copies: ReadonlyMap<string, Set<string>>;
  readonly onSelect: (instanceId: string, session: LiveSession) => void;
}) {
  const { t } = useLocale();
  const index = new Map(sessions.map((session): [string, LiveSession] => [session.id, session]));
  const parents = new Map(
    sessions.map((session): [string, string | null] => [
      session.id,
      session.parentId && session.parentId !== session.id && index.has(session.parentId)
        ? session.parentId
        : null,
    ]),
  );
  const settled = new Set<string>();
  for (const startId of index.keys()) {
    const path: string[] = [];
    const pathIds = new Set<string>();
    let nodeId: string | null = startId;
    while (nodeId && !settled.has(nodeId)) {
      if (pathIds.has(nodeId)) {
        const lastId = path[path.length - 1];
        if (lastId) parents.set(lastId, null);
        break;
      }
      pathIds.add(nodeId);
      path.push(nodeId);
      nodeId = parents.get(nodeId) ?? null;
    }
    for (const id of path) settled.add(id);
  }
  const childSessions = new Map<string | null, LiveSession[]>();
  for (const session of sessions) {
    appendGroup(childSessions, parents.get(session.id) ?? null, session);
  }
  const visible = new Set<string>();
  const directMatches = new Set(
    sessions
      .filter(
        (session) =>
          (statusFilter === "" || session.status === statusFilter) &&
          sessionMatches(session, search),
      )
      .map((session) => session.id),
  );
  for (const id of directMatches) {
    let nodeId: string | null = id;
    const visited = new Set<string>();
    while (nodeId && !visited.has(nodeId)) {
      const node = index.get(nodeId);
      if (!node) break;
      visited.add(nodeId);
      visible.add(nodeId);
      nodeId = parents.get(nodeId) ?? null;
    }
  }
  const order = (items: readonly LiveSession[]) =>
    [...items].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title, locale);
      return (b.updatedAt ?? -Infinity) - (a.updatedAt ?? -Infinity);
    });
  const groupedProjects = new Map<string, LiveSession[]>();
  for (const session of sessions) {
    const groupId =
      session.projectId === null
        ? `directory:${session.directory}`
        : `project:${session.projectId}`;
    appendGroup(groupedProjects, groupId, session);
  }
  const rootsByProject = new Map<string, Map<string, LiveSession[]>>();
  for (const root of childSessions.get(null) ?? []) {
    const projectKey =
      root.projectId === null ? `directory:${root.directory}` : `project:${root.projectId}`;
    let worktrees = rootsByProject.get(projectKey);
    if (!worktrees) {
      worktrees = new Map();
      rootsByProject.set(projectKey, worktrees);
    }
    appendGroup(worktrees, root.worktree ?? "", root);
  }
  const instanceStatus = t(
    `instance${data.instance.state.slice(0, 1).toUpperCase()}${data.instance.state.slice(1)}` as Parameters<
      typeof t
    >[0],
  );
  const lastUpdated = timeLabel(data.instance.updatedAt, locale, t("unknownValue"));

  return (
    <details className="instance-tree" open>
      <summary className="instance-summary">
        <span className={`connection-dot ${data.instance.state}`} />
        <span className="instance-name">{data.instance.label || data.instance.id}</span>
        <span className={`live-badge instance-state ${data.instance.state}`}>{instanceStatus}</span>
        <small>{t("lastUpdated", { time: lastUpdated })}</small>
        <span className="instance-total">{sessions.length}</span>
      </summary>
      <div className="instance-contents">
        {[...groupedProjects.entries()].map(([groupId, projectSessions]) => {
          const visibleProject = projectSessions.some(({ id }) => visible.has(id));
          if (!visibleProject) return null;
          const projectId = projectSessions[0]?.projectId ?? null;
          const projectName = projectId ?? projectSessions[0]?.directory ?? t("unknownValue");
          const worktrees = new Map<string, LiveSession[]>();
          for (const session of projectSessions) {
            const worktree = session.worktree ?? "";
            appendGroup(worktrees, worktree, session);
          }
          return (
            <details className="project-tree" key={groupId} open>
              <summary>
                {projectId !== null
                  ? t("projectLabel", { name: projectName })
                  : t("directoryLabel", { name: projectName })}
                <span>{projectSessions.filter(({ id }) => visible.has(id)).length}</span>
              </summary>
              {worktrees.size === 1 && worktrees.has("") ? (
                <div className="session-tree">
                  {order(rootsByProject.get(groupId)?.get("") ?? []).map((session) => (
                    <SessionNode
                      key={session.id}
                      session={session}
                      childSessions={childSessions}
                      visible={visible}
                      selected={selected}
                      copies={copies}
                      onSelect={onSelect}
                      instanceId={data.instance.id}
                      depth={0}
                    />
                  ))}
                </div>
              ) : (
                [...worktrees.entries()].map(([worktree, worktreeSessions]) => {
                  const roots = order(rootsByProject.get(groupId)?.get(worktree) ?? []);
                  return (
                    <details className="worktree-tree" key={worktree || "default"} open>
                      <summary>
                        {worktree ? t("worktreeLabel", { name: worktree }) : t("noWorktree")}
                        <span>{worktreeSessions.filter(({ id }) => visible.has(id)).length}</span>
                      </summary>
                      <div className="session-tree">
                        {roots.map((session) => (
                          <SessionNode
                            key={session.id}
                            session={session}
                            childSessions={childSessions}
                            visible={visible}
                            selected={selected}
                            copies={copies}
                            onSelect={onSelect}
                            instanceId={data.instance.id}
                            depth={0}
                          />
                        ))}
                      </div>
                    </details>
                  );
                })
              )}
            </details>
          );
        })}
      </div>
    </details>
  );
}

function SessionNode({
  session,
  childSessions,
  visible,
  selected,
  copies,
  onSelect,
  instanceId,
  depth,
}: {
  readonly session: LiveSession;
  readonly childSessions: ReadonlyMap<string | null, LiveSession[]>;
  readonly visible: ReadonlySet<string>;
  readonly selected: string | null;
  readonly copies: ReadonlyMap<string, Set<string>>;
  readonly onSelect: (instanceId: string, session: LiveSession) => void;
  readonly instanceId: string;
  readonly depth: number;
}) {
  const { t } = useLocale();
  if (!visible.has(session.id)) return null;
  const descendants = (childSessions.get(session.id) ?? []).filter(({ id }) => visible.has(id));
  const statusKey =
    `status${session.status.slice(0, 1).toUpperCase()}${session.status.slice(1)}` as Parameters<
      typeof t
    >[0];
  const outcomeKey = session.outcome
    ? (`outcome${session.outcome.slice(0, 1).toUpperCase()}${session.outcome.slice(1)}` as Parameters<
        typeof t
      >[0])
    : null;
  const overlap = Math.max(0, (copies.get(session.id)?.size ?? 0) - 1);
  return (
    <div className="session-node" style={{ "--tree-depth": depth } as CSSProperties}>
      <div className={`live-session-row ${selected === session.id ? "selected" : ""}`}>
        <button
          type="button"
          className="live-session-select"
          aria-label={t("selectLiveSession", { title: session.title || t("untitled") })}
          aria-pressed={selected === session.id}
          onClick={() => onSelect(instanceId, session)}
        >
          <span className={`live-badge status-${session.status}`}>{t(statusKey)}</span>
          <span className="session-title">{session.title || t("untitled")}</span>
          {session.delegated && (
            <span className="live-badge delegated-badge">{t("delegated")}</span>
          )}
          {outcomeKey && (
            <span className={`live-badge outcome-${session.outcome}`}>
              {t("previousOutcome", { outcome: t(outcomeKey) })}
            </span>
          )}
          {overlap > 0 && (
            <span className="live-badge overlap-badge">{t("overlap", { count: overlap })}</span>
          )}
          <time>
            {timeLabel(session.updatedAt, document.documentElement.lang, t("unknownValue"))}
          </time>
          <span className="session-id mono">{session.id}</span>
          {session.tool && <span className="session-tool mono">{session.tool}</span>}
          {session.activity &&
            activityMessages[session.activity as keyof typeof activityMessages] && (
              <span className="session-activity">
                {t(activityMessages[session.activity as keyof typeof activityMessages])}
              </span>
            )}
        </button>
      </div>
      {descendants.length > 0 && (
        <details className="child-tree" open>
          <summary>
            {t("showChildren")} <span>{descendants.length}</span>
          </summary>
          <div>
            {descendants.map((child) => (
              <SessionNode
                key={child.id}
                session={child}
                childSessions={childSessions}
                visible={visible}
                selected={selected}
                copies={copies}
                onSelect={onSelect}
                instanceId={instanceId}
                depth={depth + 1}
              />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function LiveDetails({
  selected,
  instance,
  actions,
  locale,
}: {
  readonly selected: SelectedLiveSession;
  readonly instance: MonitorUpdate["instance"] | undefined;
  readonly actions: LiveActions;
  readonly locale: string;
}) {
  const { t } = useLocale();
  const { session } = selected;
  const statusKey =
    `status${session.status.slice(0, 1).toUpperCase()}${session.status.slice(1)}` as Parameters<
      typeof t
    >[0];
  const outcomeKey = session.outcome
    ? (`outcome${session.outcome.slice(0, 1).toUpperCase()}${session.outcome.slice(1)}` as Parameters<
        typeof t
      >[0])
    : null;
  return (
    <section className="live-details" aria-label={t("selectedLiveSession")}>
      <header>
        <span className="detail-kicker">{instance?.label ?? t("unknownValue")}</span>
        <h2>{session.title || t("untitled")}</h2>
        <div className="detail-badges">
          <span className={`live-badge status-${session.status}`}>{t(statusKey)}</span>
          {outcomeKey && (
            <span className={`live-badge outcome-${session.outcome}`}>
              {t("previousOutcome", { outcome: t(outcomeKey) })}
            </span>
          )}
          {session.delegated && (
            <span className="live-badge delegated-badge">{t("delegated")}</span>
          )}
        </div>
      </header>
      <dl className="live-detail-list">
        <dt>{t("sessionId")}</dt>
        <dd className="mono">{session.id}</dd>
        <dt>{t("sessionStatus")}</dt>
        <dd>{t(statusKey)}</dd>
        <dt>{t("lastActivity")}</dt>
        <dd>{timeLabel(session.updatedAt, locale, t("unknownValue"))}</dd>
        <dt>{t("projectName")}</dt>
        <dd>{session.projectId ?? session.directory}</dd>
        {session.worktree && (
          <>
            <dt>{t("worktreeTitle")}</dt>
            <dd>{session.worktree}</dd>
          </>
        )}
        <dt>{t("directoryField")}</dt>
        <dd className="mono">{session.directory || t("unknownValue")}</dd>
        <dt>{t("agent")}</dt>
        <dd>{session.agent ?? t("unknownValue")}</dd>
        <dt>{t("model")}</dt>
        <dd>{session.model ?? t("unknownValue")}</dd>
        <dt>{t("provider")}</dt>
        <dd>{session.provider ?? t("unknownValue")}</dd>
        {session.tool && (
          <>
            <dt>{t("tool")}</dt>
            <dd className="mono">{session.tool}</dd>
          </>
        )}
        {session.activity &&
          activityMessages[session.activity as keyof typeof activityMessages] && (
            <>
              <dt>{t("recentActivity")}</dt>
              <dd>{t(activityMessages[session.activity as keyof typeof activityMessages])}</dd>
            </>
          )}
      </dl>
      <div className="live-detail-actions">
        <button
          type="button"
          disabled={actions.pending !== null}
          onClick={() => void actions.perform(session.id, "copy")}
        >
          <Copy aria-hidden="true" />
          {t("copyId")}
        </button>
      </div>
    </section>
  );
}
