import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Plus,
  Server,
  Trash2,
} from "lucide-react";
import {
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { useActions } from "../hooks/useActions";
import { useLocale } from "../i18n/locale";
import { PAGE_SIZE } from "../lib/catalog";
import {
  type MonitorEndpoint,
  type MonitorUpdate,
  type ShellSnapshot,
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
type BranchActivity = { readonly running: number; readonly retry: number };
type DisclosurePreferences = Readonly<Record<string, boolean>>;
type TreePageCounts = Readonly<Record<string, number>>;
type OverviewFilter = "total" | "running" | "retry" | "idle" | "activeInstances";
type SelectedSession = { readonly instanceId: string; readonly sessionId: string };
type SelectedLiveSession = { readonly instanceId: string; readonly session: LiveSession };
type LiveActions = Pick<ReturnType<typeof useActions>, "perform" | "pending">;
type RecentPath = {
  readonly projectKey: string;
  readonly worktree: string;
  readonly updatedAt: number;
  readonly stableKey: string;
};

function appendGroup<K, T>(groups: Map<K, T[]>, key: K, value: T): void {
  const items = groups.get(key);
  if (items) items.push(value);
  else groups.set(key, [value]);
}

function disclosureIsOpen(
  preferences: DisclosurePreferences,
  key: string,
  defaultOpen: boolean,
  temporaryOpen: boolean,
): boolean {
  return temporaryOpen || (preferences[key] ?? defaultOpen);
}

function recordDisclosureClick(
  event: ReactMouseEvent<HTMLElement>,
  key: string,
  onChange: (key: string, open: boolean) => void,
  temporaryOpen: boolean,
): void {
  event.preventDefault();
  if (temporaryOpen) return;
  const disclosure = event.currentTarget.closest("details");
  if (disclosure instanceof HTMLDetailsElement) onChange(key, !disclosure.open);
}

function sumBranchActivity(
  sessions: readonly LiveSession[],
  activityBySession: ReadonlyMap<string, BranchActivity>,
): BranchActivity {
  return sessions.reduce(
    (total, session) => {
      const branch = activityBySession.get(session.id);
      return branch
        ? { running: total.running + branch.running, retry: total.retry + branch.retry }
        : total;
    },
    { running: 0, retry: 0 },
  );
}

function isActiveInstance(instance: MonitorUpdate["instance"]): boolean {
  return instance.state === "online" || instance.state === "connecting";
}

function matchesSessionFilter(
  session: LiveSession,
  filter: Exclude<OverviewFilter, "total" | "activeInstances"> | null,
): boolean {
  if (filter === null) return true;
  if (filter === "running") return session.status === "busy" || session.status === "running";
  return session.status === filter;
}

function ActivityCounts({ counts }: { readonly counts: BranchActivity }) {
  const { t } = useLocale();
  if (counts.running === 0 && counts.retry === 0) return null;
  return (
    <span className="branch-activity-counts">
      {counts.running > 0 && (
        <span className="branch-count running">
          {t("branchRunningCount", { count: counts.running })}
        </span>
      )}
      {counts.retry > 0 && (
        <span className="branch-count retry">{t("branchRetryCount", { count: counts.retry })}</span>
      )}
    </span>
  );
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

function pathBasename(path: string): string | null {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const basename = trimmed.split(/[\\/]/).at(-1);
  if (!basename || basename === "." || basename === ".." || /^[a-z]:$/i.test(basename)) return null;
  return basename;
}

function sessionProjectGroupId(session: LiveSession): string {
  return session.projectId === null
    ? `directory:${session.directory}`
    : `project:${session.projectId}`;
}

function projectDisplayName(
  projectId: string | null,
  directory: string,
  unnamed: string,
  global: string,
): string {
  if (projectId?.toLowerCase() === "global") return global;
  const basename = pathBasename(directory);
  return basename && basename !== projectId ? basename : unnamed;
}

function latestUpdatedAt(sessions: readonly LiveSession[]): number {
  return sessions.reduce(
    (latest, session) => Math.max(latest, session.updatedAt ?? -Infinity),
    -Infinity,
  );
}

function mostRecentSession(sessions: readonly LiveSession[]): LiveSession | undefined {
  return sessions.reduce<LiveSession | undefined>((latest, session) => {
    if (!latest) return session;
    const time = session.updatedAt ?? -Infinity;
    const latestTime = latest.updatedAt ?? -Infinity;
    return time > latestTime || (time === latestTime && session.id.localeCompare(latest.id) < 0)
      ? session
      : latest;
  }, undefined);
}

function isMoreRecent(candidate: RecentPath, current: RecentPath | undefined): boolean {
  return (
    current === undefined ||
    candidate.updatedAt > current.updatedAt ||
    (candidate.updatedAt === current.updatedAt &&
      candidate.stableKey.localeCompare(current.stableKey) < 0)
  );
}

function mostRecentWorktree(
  rootSessions: ReadonlyMap<string, LiveSession[]>,
  statusFilter: Exclude<OverviewFilter, "total" | "activeInstances"> | null,
): string | undefined {
  let latest: RecentPath | undefined;
  for (const [worktree, sessions] of rootSessions) {
    const relevant = sessions.filter((session) => matchesSessionFilter(session, statusFilter));
    if (!relevant.length) continue;
    const candidate: RecentPath = {
      projectKey: "",
      worktree,
      updatedAt: latestUpdatedAt(relevant),
      stableKey: worktree,
    };
    if (isMoreRecent(candidate, latest)) latest = candidate;
  }
  return latest?.worktree;
}

function pageBranchRows(
  sessions: readonly LiveSession[],
  visible: ReadonlySet<string>,
  activePaths: ReadonlySet<string>,
  pageKey: string,
  pageCounts: TreePageCounts,
  searchActive: boolean,
): { readonly sessions: LiveSession[]; readonly remaining: number } {
  const candidates = sessions.filter(({ id }) => visible.has(id));
  if (searchActive) return { sessions: candidates, remaining: 0 };
  const limit = pageCounts[pageKey] ?? PAGE_SIZE;
  let shownInactive = 0;
  const shown = candidates.filter((session) => {
    if (activePaths.has(session.id)) return true;
    if (shownInactive >= limit) return false;
    shownInactive += 1;
    return true;
  });
  return { sessions: shown, remaining: candidates.length - shown.length };
}

function LoadMoreBranch({
  remaining,
  onLoadMore,
}: {
  readonly remaining: number;
  readonly onLoadMore: () => void;
}) {
  const { t, number } = useLocale();
  if (remaining <= 0) return null;
  return (
    <button className="live-load-more" type="button" onClick={onLoadMore}>
      {t("loadMore", { count: number(Math.min(PAGE_SIZE, remaining)) })}
    </button>
  );
}

function DisclosureChevron({ open }: { readonly open: boolean }) {
  return open ? (
    <ChevronDown className="disclosure-chevron" aria-hidden="true" />
  ) : (
    <ChevronRight className="disclosure-chevron" aria-hidden="true" />
  );
}

export type LiveMonitorSelectionRequest = {
  readonly instanceId: string;
  readonly sessionId: string;
  readonly token: number;
};

export function LiveMonitor({
  desktop,
  actions,
  selectionRequest,
}: {
  readonly desktop: boolean;
  readonly actions: LiveActions;
  readonly selectionRequest?: LiveMonitorSelectionRequest | null | undefined;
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
  const [overviewFilter, setOverviewFilter] = useState<OverviewFilter>("total");
  const [sort, setSort] = useState<"activity" | "title">("activity");
  const [selected, setSelected] = useState<SelectedSession | null>(null);
  const [disclosurePreferences, setDisclosurePreferences] = useState<Record<string, boolean>>({});
  const [treePageCounts, setTreePageCounts] = useState<TreePageCounts>({});
  const sequence = useRef(0);
  const handle = useRef<{ readonly id: number; readonly sequence: number } | null>(null);
  const passwordsRef = useRef(passwords);
  passwordsRef.current = passwords;
  const appliedSelectionToken = useRef<number | null>(null);
  const revealedSelectionToken = useRef<number | null>(null);

  useEffect(() => {
    if (!selectionRequest || appliedSelectionToken.current === selectionRequest.token) return;
    appliedSelectionToken.current = selectionRequest.token;
    setSelected({ instanceId: selectionRequest.instanceId, sessionId: selectionRequest.sessionId });
    setSearch("");
    setOverviewFilter("total");
  }, [selectionRequest]);

  useEffect(() => {
    if (!selectionRequest || revealedSelectionToken.current === selectionRequest.token) return;
    const targetInstance = instances[selectionRequest.instanceId];
    const targetSession = targetInstance?.sessions.find(
      (session) => session.id === selectionRequest.sessionId,
    );
    if (!targetInstance || !targetSession) return;
    revealedSelectionToken.current = selectionRequest.token;
    const groupId = sessionProjectGroupId(targetSession);
    const worktree = targetSession.worktree ?? "";
    const instanceKey = JSON.stringify(["instance", selectionRequest.instanceId]);
    const projectKey = JSON.stringify(["project", selectionRequest.instanceId, groupId]);
    const worktreeKey = JSON.stringify([
      "worktree",
      selectionRequest.instanceId,
      groupId,
      worktree,
    ]);
    setDisclosurePreferences((current) => ({
      ...current,
      [instanceKey]: true,
      [projectKey]: true,
      ...(worktree ? { [worktreeKey]: true } : {}),
    }));
  }, [selectionRequest, instances]);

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
  const activeInstances = Object.values(instances).filter(({ instance }) =>
    isActiveInstance(instance),
  ).length;
  const sessionFilter =
    overviewFilter === "running" || overviewFilter === "retry" || overviewFilter === "idle"
      ? overviewFilter
      : null;
  const searchTerm = search.trim().toLocaleLowerCase();
  const visibleInstances = Object.values(instances)
    .filter(({ instance }) => overviewFilter !== "activeInstances" || isActiveInstance(instance))
    .sort((a, b) => {
      if (sort === "title") {
        return (a.instance.label || a.instance.id).localeCompare(
          b.instance.label || b.instance.id,
          locale,
        );
      }
      const latestFor = (item: InstanceData) => {
        const relevant = item.sessions.filter(
          (session) =>
            matchesSessionFilter(session, sessionFilter) && sessionMatches(session, searchTerm),
        );
        return relevant.length > 0
          ? latestUpdatedAt(relevant)
          : (item.instance.updatedAt ?? -Infinity);
      };
      const diff = latestFor(b) - latestFor(a);
      if (diff !== 0) return diff;
      return (a.instance.label || a.instance.id).localeCompare(
        b.instance.label || b.instance.id,
        locale,
      );
    });
  const candidateRecords = records.filter(
    ({ instance }) => overviewFilter !== "activeInstances" || isActiveInstance(instance),
  );
  const matchingRecords = candidateRecords.filter(
    ({ session }) =>
      matchesSessionFilter(session, sessionFilter) && sessionMatches(session, searchTerm),
  );
  const selectedSession = selected
    ? instances[selected.instanceId]?.sessions.find((session) => session.id === selected.sessionId)
    : undefined;
  const selectSession = (instanceId: string, session: LiveSession) =>
    setSelected({ instanceId, sessionId: session.id });
  const changeDisclosure = useCallback((key: string, open: boolean) => {
    setDisclosurePreferences((current) =>
      current[key] === open ? current : { ...current, [key]: open },
    );
  }, []);
  const loadMoreBranch = useCallback((key: string) => {
    setTreePageCounts((current) => ({
      ...current,
      [key]: (current[key] ?? PAGE_SIZE) + PAGE_SIZE,
    }));
  }, []);
  const selectOverviewFilter = (next: OverviewFilter) => {
    setOverviewFilter((current) => (next === "total" || current === next ? "total" : next));
  };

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
        <fieldset className="live-counts">
          <legend className="live-counts-legend">{t("sessionOverviewFilters")}</legend>
          <button
            type="button"
            className={`live-count ${overviewFilter === "total" ? "live-count-primary" : ""}`}
            aria-label={`${t("totalLive")}: ${copies.size}`}
            aria-pressed={overviewFilter === "total"}
            onClick={() => selectOverviewFilter("total")}
          >
            <strong>{copies.size}</strong>
            <span>{t("totalLive")}</span>
          </button>
          <button
            type="button"
            className={`live-count ${overviewFilter === "running" ? "live-count-primary" : ""}`}
            aria-label={`${t("runningCount")}: ${countSessions("running")}`}
            aria-pressed={overviewFilter === "running"}
            onClick={() => selectOverviewFilter("running")}
          >
            <strong>{countSessions("running")}</strong>
            <span>{t("runningCount")}</span>
          </button>
          <button
            type="button"
            className={`live-count ${overviewFilter === "retry" ? "live-count-primary" : ""}`}
            aria-label={`${t("retryCount")}: ${countSessions("retry")}`}
            aria-pressed={overviewFilter === "retry"}
            onClick={() => selectOverviewFilter("retry")}
          >
            <strong>{countSessions("retry")}</strong>
            <span>{t("retryCount")}</span>
          </button>
          <button
            type="button"
            className={`live-count ${overviewFilter === "idle" ? "live-count-primary" : ""}`}
            aria-label={`${t("idleCount")}: ${countSessions("idle")}`}
            aria-pressed={overviewFilter === "idle"}
            onClick={() => selectOverviewFilter("idle")}
          >
            <strong>{countSessions("idle")}</strong>
            <span>{t("idleCount")}</span>
          </button>
          <button
            type="button"
            className={`live-count ${overviewFilter === "activeInstances" ? "live-count-primary" : ""}`}
            aria-label={`${t("activeInstances")}: ${activeInstances}`}
            aria-pressed={overviewFilter === "activeInstances"}
            onClick={() => selectOverviewFilter("activeInstances")}
          >
            <strong>{activeInstances}</strong>
            <span>{t("activeInstances")}</span>
          </button>
        </fieldset>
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
          {!visibleInstances.length ? (
            <div className="live-empty">
              <Activity aria-hidden="true" />
              <h2>
                {overviewFilter === "activeInstances" ? t("noActiveInstances") : t("liveEmpty")}
              </h2>
              <p>
                {overviewFilter === "activeInstances"
                  ? t("noActiveInstancesHelp")
                  : t("liveEmptyHelp")}
              </p>
            </div>
          ) : (
            visibleInstances.map(({ instance, sessions }) => (
              <InstanceTree
                key={instance.id}
                data={{ instance, sessions }}
                sessions={sessions}
                locale={locale}
                search={searchTerm}
                statusFilter={sessionFilter}
                overviewFilter={overviewFilter}
                sort={sort}
                selected={selected?.instanceId === instance.id ? selected.sessionId : null}
                copies={copies}
                onSelect={selectSession}
                disclosurePreferences={disclosurePreferences}
                onDisclosureChange={changeDisclosure}
                pageCounts={treePageCounts}
                onLoadMore={loadMoreBranch}
              />
            ))
          )}
          {candidateRecords.length > 0 && !matchingRecords.length && (
            <p className="live-empty-filter">{t("noFilteredSessions")}</p>
          )}
        </section>
        {selected && selectedSession ? (
          <LiveDetails
            selected={{ instanceId: selected.instanceId, session: selectedSession }}
            instance={instances[selected.instanceId]?.instance}
            shells={selectedSession.shells ?? []}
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
  overviewFilter,
  sort,
  selected,
  copies,
  onSelect,
  disclosurePreferences,
  onDisclosureChange,
  pageCounts,
  onLoadMore,
}: {
  readonly data: InstanceData;
  readonly sessions: readonly LiveSession[];
  readonly locale: string;
  readonly search: string;
  readonly statusFilter: Exclude<OverviewFilter, "total" | "activeInstances"> | null;
  readonly overviewFilter: OverviewFilter;
  readonly sort: "activity" | "title";
  readonly selected: string | null;
  readonly copies: ReadonlyMap<string, Set<string>>;
  readonly onSelect: (instanceId: string, session: LiveSession) => void;
  readonly disclosurePreferences: DisclosurePreferences;
  readonly onDisclosureChange: (key: string, open: boolean) => void;
  readonly pageCounts: TreePageCounts;
  readonly onLoadMore: (key: string) => void;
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
  const activityBySession = new Map<string, BranchActivity>();
  const visited = new Set<string>();
  const traversal = (childSessions.get(null) ?? []).map((session) => ({ session, exit: false }));
  while (traversal.length > 0) {
    const frame = traversal.pop();
    if (!frame) continue;
    const { session } = frame;
    if (frame.exit) {
      const descendants = sumBranchActivity(childSessions.get(session.id) ?? [], activityBySession);
      activityBySession.set(session.id, {
        running:
          descendants.running + (session.status === "busy" || session.status === "running" ? 1 : 0),
        retry: descendants.retry + (session.status === "retry" ? 1 : 0),
      });
    } else if (!visited.has(session.id)) {
      visited.add(session.id);
      traversal.push({ session, exit: true });
      const descendants = childSessions.get(session.id) ?? [];
      for (let index = descendants.length - 1; index >= 0; index -= 1) {
        const child = descendants[index];
        if (child && !visited.has(child.id)) traversal.push({ session: child, exit: false });
      }
    }
  }
  const visible = new Set<string>();
  const directMatches = new Set(
    sessions
      .filter(
        (session) => matchesSessionFilter(session, statusFilter) && sessionMatches(session, search),
      )
      .map((session) => session.id),
  );
  const activePaths = new Set<string>();
  for (const id of directMatches) {
    let nodeId: string | null = id;
    const visited = new Set<string>();
    while (nodeId && !visited.has(nodeId)) {
      const node = index.get(nodeId);
      if (!node) break;
      visited.add(nodeId);
      visible.add(nodeId);
      if (
        statusFilter === "running" ||
        matchesSessionFilter(node, "running") ||
        node.status === "retry"
      )
        activePaths.add(nodeId);
      nodeId = parents.get(nodeId) ?? null;
    }
  }
  if (statusFilter === "running" && !search) {
    const pending = [...directMatches];
    const included = new Set<string>();
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (included.has(id)) continue;
      included.add(id);
      visible.add(id);
      for (const child of childSessions.get(id) ?? []) pending.push(child.id);
    }
  }
  const latestVisibleBySession = new Map<string, number>();
  const latestVisited = new Set<string>();
  const latestTraversal = (childSessions.get(null) ?? []).map((session) => ({
    session,
    exit: false,
  }));
  while (latestTraversal.length > 0) {
    const frame = latestTraversal.pop();
    if (!frame) continue;
    const { session } = frame;
    if (frame.exit) {
      let maxUpdated = visible.has(session.id) ? (session.updatedAt ?? -Infinity) : -Infinity;
      for (const child of childSessions.get(session.id) ?? []) {
        maxUpdated = Math.max(maxUpdated, latestVisibleBySession.get(child.id) ?? -Infinity);
      }
      latestVisibleBySession.set(session.id, maxUpdated);
    } else if (!latestVisited.has(session.id)) {
      latestVisited.add(session.id);
      latestTraversal.push({ session, exit: true });
      const descendants = childSessions.get(session.id) ?? [];
      for (let idx = descendants.length - 1; idx >= 0; idx -= 1) {
        const child = descendants[idx];
        if (child && !latestVisited.has(child.id))
          latestTraversal.push({ session: child, exit: false });
      }
    }
  }
  const order = (items: readonly LiveSession[]) =>
    [...items].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title, locale);
      const diff =
        (latestVisibleBySession.get(b.id) ?? b.updatedAt ?? -Infinity) -
        (latestVisibleBySession.get(a.id) ?? a.updatedAt ?? -Infinity);
      if (diff !== 0) return diff;
      const ownDiff = (b.updatedAt ?? -Infinity) - (a.updatedAt ?? -Infinity);
      if (ownDiff !== 0) return ownDiff;
      return a.title.localeCompare(b.title, locale);
    });
  const groupedProjects = new Map<string, LiveSession[]>();
  const worktreesByProject = new Map<string, Map<string, LiveSession[]>>();
  for (const session of sessions) {
    const groupId = sessionProjectGroupId(session);
    appendGroup(groupedProjects, groupId, session);
    let worktrees = worktreesByProject.get(groupId);
    if (!worktrees) {
      worktrees = new Map();
      worktreesByProject.set(groupId, worktrees);
    }
    appendGroup(worktrees, session.worktree ?? "", session);
  }
  const rootsByProject = new Map<string, Map<string, LiveSession[]>>();
  for (const root of childSessions.get(null) ?? []) {
    const projectKey = sessionProjectGroupId(root);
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
  const instanceActivity = sumBranchActivity(childSessions.get(null) ?? [], activityBySession);
  const instanceKey = JSON.stringify(["instance", data.instance.id]);
  const searchActive = search.length > 0;
  const instanceVisible = searchActive && sessions.some(({ id }) => visible.has(id));
  const instanceOpen = disclosureIsOpen(
    disclosurePreferences,
    instanceKey,
    sessions.length > 0,
    instanceVisible,
  );
  const chooseRecentPath =
    !searchActive &&
    (overviewFilter === "idle" ||
      (overviewFilter === "total" &&
        instanceActivity.running === 0 &&
        instanceActivity.retry === 0));
  const recentStatusFilter = statusFilter;
  let recentPath: RecentPath | undefined;
  for (const [projectKey, worktrees] of worktreesByProject) {
    for (const [worktree, worktreeSessions] of worktrees) {
      if (!rootsByProject.get(projectKey)?.get(worktree)?.length) continue;
      const recentSessions = worktreeSessions.filter((session) =>
        matchesSessionFilter(session, recentStatusFilter),
      );
      if (!recentSessions.length) continue;
      const candidate: RecentPath = {
        projectKey,
        worktree,
        updatedAt: latestUpdatedAt(recentSessions),
        stableKey: JSON.stringify([projectKey, worktree]),
      };
      if (chooseRecentPath && isMoreRecent(candidate, recentPath)) recentPath = candidate;
    }
  }
  return (
    <details className="instance-tree" open={instanceOpen}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: summary is the native keyboard/mouse trigger; controlled open state prevents a duplicate toggle. */}
      <summary
        className="instance-summary"
        onClick={(event) =>
          recordDisclosureClick(event, instanceKey, onDisclosureChange, instanceVisible)
        }
      >
        <DisclosureChevron open={instanceOpen} />
        <span className={`connection-dot ${data.instance.state}`} />
        <span className="instance-name">{data.instance.label || data.instance.id}</span>
        <span className={`live-badge instance-state ${data.instance.state}`}>{instanceStatus}</span>
        <small>{t("lastUpdated", { time: lastUpdated })}</small>
        <ActivityCounts counts={instanceActivity} />
        <span className="instance-total">{sessions.length}</span>
      </summary>
      <div className="instance-contents">
        {[...groupedProjects.entries()]
          .map(([groupId, projectSessions]) => {
            const visibleSessions = projectSessions.filter(({ id }) => visible.has(id));
            if (visibleSessions.length === 0) return null;
            const projectId = projectSessions[0]?.projectId ?? null;
            const projectRoots = [...(rootsByProject.get(groupId)?.values() ?? [])].flat();
            const representativeRoot =
              mostRecentSession(projectRoots.filter((session) => session.worktree)) ??
              mostRecentSession(projectRoots);
            const stableWorktreePath = [
              ...new Set(
                projectSessions
                  .map(({ worktree }) => worktree)
                  .filter((worktree): worktree is string => worktree !== null && worktree !== ""),
              ),
            ].sort((a, b) => a.localeCompare(b))[0];
            const projectDirectory =
              representativeRoot?.directory ?? projectSessions[0]?.directory ?? "";
            const projectNamePath =
              representativeRoot?.worktree ?? stableWorktreePath ?? projectDirectory;
            const projectName =
              projectId === null
                ? (pathBasename(projectNamePath) ?? t("pathUnavailable"))
                : projectDisplayName(
                    projectId,
                    projectNamePath,
                    t("unnamedProject"),
                    t("globalProject"),
                  );
            return {
              groupId,
              visibleSessions,
              projectId,
              projectRoots,
              projectDirectory,
              projectNamePath,
              projectName,
              latestActivity: latestUpdatedAt(visibleSessions),
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
          .sort((a, b) => {
            if (sort === "title") return a.projectName.localeCompare(b.projectName, locale);
            const diff = b.latestActivity - a.latestActivity;
            return diff !== 0 ? diff : a.projectName.localeCompare(b.projectName, locale);
          })
          .map(
            ({
              groupId,
              visibleSessions,
              projectId,
              projectRoots,
              projectDirectory,
              projectNamePath,
              projectName,
            }) => {
              const projectTooltip = [
                projectNamePath || t("pathUnavailable"),
                projectDirectory && projectDirectory !== projectNamePath ? projectDirectory : null,
                projectId === null ? null : `${t("projectId")}: ${projectId}`,
              ]
                .filter(Boolean)
                .join(" · ");
              const projectActivity = sumBranchActivity(projectRoots, activityBySession);
              const projectKey = JSON.stringify(["project", data.instance.id, groupId]);
              const projectVisible = searchActive && visibleSessions.length > 0;
              const projectOpen = disclosureIsOpen(
                disclosurePreferences,
                projectKey,
                (overviewFilter !== "idle" &&
                  (projectActivity.running > 0 || projectActivity.retry > 0)) ||
                  recentPath?.projectKey === groupId,
                projectVisible,
              );
              const worktrees = worktreesByProject.get(groupId) ?? new Map<string, LiveSession[]>();
              const projectRootGroups =
                rootsByProject.get(groupId) ?? new Map<string, LiveSession[]>();
              const projectRecentWorktree = mostRecentWorktree(
                projectRootGroups,
                recentStatusFilter,
              );
              const projectPageKey = JSON.stringify([
                "project-sessions",
                data.instance.id,
                groupId,
              ]);
              const projectPage = pageBranchRows(
                order(projectRootGroups.get("") ?? []),
                visible,
                activePaths,
                projectPageKey,
                pageCounts,
                searchActive,
              );
              const handleProjectDisclosureClick = (event: ReactMouseEvent<HTMLElement>) => {
                const details = event.currentTarget.closest("details");
                const opening = details instanceof HTMLDetailsElement && !details.open;
                recordDisclosureClick(event, projectKey, onDisclosureChange, projectVisible);
                const recentWorktree = projectRecentWorktree;
                const recentWorktreeKey = JSON.stringify([
                  "worktree",
                  data.instance.id,
                  groupId,
                  recentWorktree,
                ]);
                if (
                  opening &&
                  !projectVisible &&
                  recentWorktree !== undefined &&
                  disclosurePreferences[recentWorktreeKey] === undefined
                )
                  onDisclosureChange(recentWorktreeKey, true);
              };
              const orderedWorktrees = [...worktrees.entries()]
                .map(([worktree, worktreeSessions]) => {
                  const visibleWorktreeSessions = worktreeSessions.filter(({ id }) =>
                    visible.has(id),
                  );
                  if (visibleWorktreeSessions.length === 0) return null;
                  const worktreeDisplayName = pathBasename(worktree) ?? worktree;
                  return {
                    worktree,
                    worktreeSessions,
                    visibleWorktreeSessions,
                    worktreeDisplayName,
                    latestActivity: latestUpdatedAt(visibleWorktreeSessions),
                  };
                })
                .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
                .sort((a, b) => {
                  if (sort === "title")
                    return a.worktreeDisplayName.localeCompare(b.worktreeDisplayName, locale);
                  const diff = b.latestActivity - a.latestActivity;
                  return diff !== 0
                    ? diff
                    : a.worktreeDisplayName.localeCompare(b.worktreeDisplayName, locale);
                });
              return (
                <details className="project-tree" key={groupId} open={projectOpen}>
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: summary is the native keyboard/mouse trigger; controlled open state prevents a duplicate toggle. */}
                  <summary title={projectTooltip} onClick={handleProjectDisclosureClick}>
                    <DisclosureChevron open={projectOpen} />
                    {projectId === null
                      ? t("directoryLabel", { name: projectName })
                      : projectId.toLowerCase() === "global"
                        ? projectName
                        : t("projectLabel", { name: projectName })}
                    <ActivityCounts counts={projectActivity} />
                    <span>{visibleSessions.length}</span>
                  </summary>
                  {worktrees.size === 1 && worktrees.has("") ? (
                    <div className="session-tree">
                      {projectPage.sessions.map((session) => (
                        <SessionNode
                          key={session.id}
                          session={session}
                          childSessions={childSessions}
                          activityBySession={activityBySession}
                          activePaths={activePaths}
                          visible={visible}
                          selected={selected}
                          copies={copies}
                          onSelect={onSelect}
                          instanceId={data.instance.id}
                          depth={0}
                          disclosurePreferences={disclosurePreferences}
                          onDisclosureChange={onDisclosureChange}
                          searchActive={searchActive}
                          overviewFilter={overviewFilter}
                          pageCounts={pageCounts}
                          onLoadMore={onLoadMore}
                          orderSessions={order}
                        />
                      ))}
                      <LoadMoreBranch
                        remaining={projectPage.remaining}
                        onLoadMore={() => onLoadMore(projectPageKey)}
                      />
                    </div>
                  ) : (
                    orderedWorktrees.map(
                      ({ worktree, visibleWorktreeSessions, worktreeDisplayName }) => {
                        const worktreeRoots = projectRootGroups.get(worktree) ?? [];
                        const roots = order(worktreeRoots);
                        const worktreeActivity = sumBranchActivity(
                          worktreeRoots,
                          activityBySession,
                        );
                        const worktreeKey = JSON.stringify([
                          "worktree",
                          data.instance.id,
                          groupId,
                          worktree,
                        ]);
                        const worktreeVisible = searchActive && visibleWorktreeSessions.length > 0;
                        const recentWorktreeForOpenProject =
                          projectOpen && projectRecentWorktree === worktree;
                        const worktreeOpen = disclosureIsOpen(
                          disclosurePreferences,
                          worktreeKey,
                          (overviewFilter !== "idle" &&
                            (worktreeActivity.running > 0 || worktreeActivity.retry > 0)) ||
                            (recentPath?.projectKey === groupId &&
                              recentPath.worktree === worktree) ||
                            recentWorktreeForOpenProject,
                          worktreeVisible,
                        );
                        const pageKey = JSON.stringify([
                          "worktree-sessions",
                          data.instance.id,
                          groupId,
                          worktree,
                        ]);
                        const page = pageBranchRows(
                          roots,
                          visible,
                          activePaths,
                          pageKey,
                          pageCounts,
                          searchActive,
                        );
                        return (
                          <details
                            className="worktree-tree"
                            key={worktree || "default"}
                            open={worktreeOpen}
                          >
                            {/* biome-ignore lint/a11y/noStaticElementInteractions: summary is the native keyboard/mouse trigger; controlled open state prevents a duplicate toggle. */}
                            <summary
                              title={worktree || undefined}
                              onClick={(event) =>
                                recordDisclosureClick(
                                  event,
                                  worktreeKey,
                                  onDisclosureChange,
                                  worktreeVisible,
                                )
                              }
                            >
                              <DisclosureChevron open={worktreeOpen} />
                              {worktree
                                ? t("worktreeLabel", { name: worktreeDisplayName })
                                : t("noWorktree")}
                              <ActivityCounts counts={worktreeActivity} />
                              <span>{visibleWorktreeSessions.length}</span>
                            </summary>
                            <div className="session-tree">
                              {page.sessions.map((session) => (
                                <SessionNode
                                  key={session.id}
                                  session={session}
                                  childSessions={childSessions}
                                  activityBySession={activityBySession}
                                  activePaths={activePaths}
                                  visible={visible}
                                  selected={selected}
                                  copies={copies}
                                  onSelect={onSelect}
                                  instanceId={data.instance.id}
                                  depth={0}
                                  disclosurePreferences={disclosurePreferences}
                                  onDisclosureChange={onDisclosureChange}
                                  searchActive={searchActive}
                                  overviewFilter={overviewFilter}
                                  pageCounts={pageCounts}
                                  onLoadMore={onLoadMore}
                                  orderSessions={order}
                                />
                              ))}
                              <LoadMoreBranch
                                remaining={page.remaining}
                                onLoadMore={() => onLoadMore(pageKey)}
                              />
                            </div>
                          </details>
                        );
                      },
                    )
                  )}
                </details>
              );
            },
          )}
      </div>
    </details>
  );
}

function SessionNode({
  session,
  childSessions,
  activityBySession,
  activePaths,
  visible,
  selected,
  copies,
  onSelect,
  instanceId,
  depth,
  disclosurePreferences,
  onDisclosureChange,
  pageCounts,
  onLoadMore,
  searchActive,
  overviewFilter,
  orderSessions,
}: {
  readonly session: LiveSession;
  readonly childSessions: ReadonlyMap<string | null, LiveSession[]>;
  readonly activityBySession: ReadonlyMap<string, BranchActivity>;
  readonly activePaths: ReadonlySet<string>;
  readonly visible: ReadonlySet<string>;
  readonly selected: string | null;
  readonly copies: ReadonlyMap<string, Set<string>>;
  readonly onSelect: (instanceId: string, session: LiveSession) => void;
  readonly instanceId: string;
  readonly depth: number;
  readonly disclosurePreferences: DisclosurePreferences;
  readonly onDisclosureChange: (key: string, open: boolean) => void;
  readonly pageCounts: TreePageCounts;
  readonly onLoadMore: (key: string) => void;
  readonly searchActive: boolean;
  readonly overviewFilter: OverviewFilter;
  readonly orderSessions: (items: readonly LiveSession[]) => LiveSession[];
}) {
  const { t } = useLocale();
  if (!visible.has(session.id)) return null;
  const visibleChildren = orderSessions(
    (childSessions.get(session.id) ?? []).filter(({ id }) => visible.has(id)),
  );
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
  const childSessionsForBranch = childSessions.get(session.id) ?? [];
  const childActivity = sumBranchActivity(childSessionsForBranch, activityBySession);
  const childKey = JSON.stringify(["children", instanceId, session.id]);
  const childPage = pageBranchRows(
    visibleChildren,
    visible,
    activePaths,
    childKey,
    pageCounts,
    searchActive,
  );
  const childOpen = disclosureIsOpen(
    disclosurePreferences,
    childKey,
    overviewFilter === "running" ||
      (overviewFilter !== "idle" && (childActivity.running > 0 || childActivity.retry > 0)),
    searchActive && visibleChildren.length > 0,
  );
  const rowActivityClass =
    session.status === "busy" || session.status === "running"
      ? "active"
      : session.status === "retry"
        ? "retry"
        : "";
  const hasRunningShell = session.shells?.some((shell) => shell.status === "running") ?? false;
  return (
    <div className="session-node" style={{ "--tree-depth": depth } as CSSProperties}>
      <div
        className={`live-session-row ${rowActivityClass} ${selected === session.id ? "selected" : ""}`}
      >
        <button
          type="button"
          className="live-session-select"
          aria-label={t("selectLiveSession", { title: session.title || t("untitled") })}
          aria-pressed={selected === session.id}
          onClick={() => onSelect(instanceId, session)}
        >
          <span className={`live-badge status-${session.status}`}>{t(statusKey)}</span>
          <span className="session-title">{session.title || t("untitled")}</span>
          {hasRunningShell && (
            <span className="live-badge shell-running-badge">{t("shellRunning")}</span>
          )}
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
      {visibleChildren.length > 0 && (
        <details className="child-tree" open={childOpen}>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: summary is the native keyboard/mouse trigger; controlled open state prevents a duplicate toggle. */}
          <summary
            onClick={(event) =>
              recordDisclosureClick(
                event,
                childKey,
                onDisclosureChange,
                searchActive && visibleChildren.length > 0,
              )
            }
          >
            <DisclosureChevron open={childOpen} />
            {t("showChildren")}
            <ActivityCounts counts={childActivity} />
            <span>{visibleChildren.length}</span>
          </summary>
          <div>
            {childPage.sessions.map((child) => (
              <SessionNode
                key={child.id}
                session={child}
                childSessions={childSessions}
                activityBySession={activityBySession}
                activePaths={activePaths}
                visible={visible}
                selected={selected}
                copies={copies}
                onSelect={onSelect}
                instanceId={instanceId}
                depth={depth + 1}
                disclosurePreferences={disclosurePreferences}
                onDisclosureChange={onDisclosureChange}
                pageCounts={pageCounts}
                onLoadMore={onLoadMore}
                searchActive={searchActive}
                overviewFilter={overviewFilter}
                orderSessions={orderSessions}
              />
            ))}
            <LoadMoreBranch
              remaining={childPage.remaining}
              onLoadMore={() => onLoadMore(childKey)}
            />
          </div>
        </details>
      )}
    </div>
  );
}

function LiveDetails({
  selected,
  instance,
  shells,
  actions,
  locale,
}: {
  readonly selected: SelectedLiveSession;
  readonly instance: MonitorUpdate["instance"] | undefined;
  readonly shells: readonly ShellSnapshot[];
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
        {session.projectId !== null && (
          <>
            <dt>{t("projectName")}</dt>
            <dd title={session.worktree ?? session.directory}>
              {projectDisplayName(
                session.projectId,
                session.worktree ?? session.directory,
                t("unnamedProject"),
                t("globalProject"),
              )}
            </dd>
            <dt>{t("projectId")}</dt>
            <dd className="mono">{session.projectId}</dd>
          </>
        )}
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
      {shells.length > 0 && (
        <section className="live-shells" aria-label={t("shellCommands")}>
          <h3>{t("shellCommands")}</h3>
          <ul>
            {shells.map((shell) => {
              const shellStatusKey =
                `shellStatus${shell.status.slice(0, 1).toUpperCase()}${shell.status.slice(1)}` as Parameters<
                  typeof t
                >[0];
              return (
                <li key={shell.id}>
                  <code className="shell-command">{shell.command}</code>
                  <span className="shell-state">
                    <span className={`live-badge shell-status status-${shell.status}`}>
                      {t(shellStatusKey)}
                    </span>
                    {shell.status === "exited" && shell.exitCode !== null && (
                      <span className="shell-exit-code">
                        {t("shellExitCode", { code: shell.exitCode })}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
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
