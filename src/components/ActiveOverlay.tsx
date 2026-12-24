import { getCurrentWindow } from "@tauri-apps/api/window";
import { Activity, Check, X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTheme } from "../hooks/useTheme";
import { useLocale } from "../i18n/locale";
import {
  type ActiveOverlayAppearance,
  type ActiveOverlayRow,
  type ActiveOverlaySnapshot,
  beginActiveOverlayResize,
  closeActiveOverlay,
  dismissActiveOverlaySession,
  getActiveOverlayAppearance,
  getActiveOverlaySnapshot,
  listenActiveOverlayAppearance,
  listenActiveOverlayUpdate,
  selectActiveOverlaySession,
} from "../lib/overlayApi";

const DEFAULT_APPEARANCE: ActiveOverlayAppearance = {
  opacity: 84,
  color: null,
  showMachineName: true,
};

const OVERLAY_STATUS_KEYS = {
  running: "statusRunning",
  retry: "statusRetry",
  completed: "statusCompleted",
  failed: "statusFailed",
  interrupted: "statusInterrupted",
  stopped: "statusStopped",
  unknown: "statusUnknown",
} as const;

function isOverlayRowActive(status: ActiveOverlayRow["status"]): boolean {
  return status === "running" || status === "retry";
}

function shortWorktree(value: string): string | null {
  const trimmed = value.trim().replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).at(-1);
  if (!name || name === "." || name === ".." || /^[a-z]:$/i.test(name)) return null;
  return name;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function overlayStyle(appearance: ActiveOverlayAppearance): CSSProperties {
  const opacity = appearance.opacity;
  const alpha = Math.round(opacity) / 100;
  if (appearance.color) {
    const hex = appearance.color.slice(1);
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const lightBg = relativeLuminance(r, g, b) > 0.179;
    return {
      "--overlay-bg": `rgba(${r}, ${g}, ${b}, ${alpha})`,
      "--overlay-fg": lightBg ? "#11161c" : "#f5f7fa",
      "--overlay-fg-muted": lightBg ? "rgba(17, 22, 28, 0.72)" : "rgba(245, 247, 250, 0.78)",
      "--overlay-header-bg": lightBg ? "rgba(17, 22, 28, 0.08)" : "rgba(255, 255, 255, 0.08)",
      "--overlay-border": lightBg ? "rgba(17, 22, 28, 0.24)" : "rgba(255, 255, 255, 0.24)",
      "--overlay-row-bg": lightBg ? "rgba(255, 255, 255, 0.26)" : "rgba(0, 0, 0, 0.24)",
      "--overlay-grip": lightBg ? "rgba(17, 22, 28, 0.52)" : "rgba(245, 247, 250, 0.56)",
      "--overlay-badge-bg": lightBg ? "rgba(16, 22, 28, 0.88)" : "rgba(12, 16, 22, 0.82)",
      "--overlay-completed-heading": lightBg ? "#084c2e" : "#6df2ba",
      "--overlay-completed-divider": lightBg ? "rgba(8, 76, 46, 0.42)" : "rgba(52, 232, 158, 0.55)",
      "--overlay-completed-bg": lightBg ? "rgba(255, 255, 255, 0.72)" : "rgba(11, 24, 21, 0.62)",
      "--overlay-completed-border": lightBg ? "#0e7a4c" : "rgba(52, 232, 158, 0.74)",
      "--overlay-completed-banner-bg": lightBg
        ? "linear-gradient(90deg, #0e7a4c 0%, #0a633d 100%)"
        : "linear-gradient(90deg, #24d98e 0%, #16a86e 100%)",
      "--overlay-completed-banner-fg": lightBg ? "#ffffff" : "#052115",
      "--overlay-completed-dismiss-bg": lightBg
        ? "rgba(255, 255, 255, 0.2)"
        : "rgba(5, 33, 21, 0.16)",
    } as CSSProperties;
  }
  return {
    "--overlay-bg": `color-mix(in srgb, var(--panel) ${opacity}%, transparent)`,
    "--overlay-fg": "var(--text)",
    "--overlay-fg-muted": "var(--secondary)",
    "--overlay-header-bg": `color-mix(in srgb, var(--panel) ${Math.min(100, opacity + 6)}%, transparent)`,
    "--overlay-border": "color-mix(in srgb, var(--border) 82%, transparent)",
    "--overlay-row-bg": `color-mix(in srgb, var(--elevated) ${Math.min(100, opacity + 4)}%, transparent)`,
    "--overlay-grip": "color-mix(in srgb, var(--muted) 65%, transparent)",
    "--overlay-badge-bg": "var(--inset)",
  } as CSSProperties;
}

export function ActiveOverlay() {
  useTheme();
  const { t, number } = useLocale();
  const [snapshot, setSnapshot] = useState<ActiveOverlaySnapshot | null>(null);
  const [appearance, setAppearance] = useState<ActiveOverlayAppearance>(DEFAULT_APPEARANCE);
  const [failed, setFailed] = useState(false);
  const latestRevision = useRef(-1);
  const receivedAppearanceEvent = useRef(false);

  useEffect(() => {
    document.documentElement.classList.add("overlay-mode");
    return () => {
      document.documentElement.classList.remove("overlay-mode");
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenUpdate: (() => void) | undefined;
    let unlistenAppearance: (() => void) | undefined;

    const applySnapshot = (next: ActiveOverlaySnapshot) => {
      if (!active || next.revision < latestRevision.current) return;
      latestRevision.current = next.revision;
      setSnapshot(next);
      setFailed(false);
    };

    void (async () => {
      try {
        const stop = await listenActiveOverlayUpdate(applySnapshot);
        if (!active) {
          stop();
          return;
        }
        unlistenUpdate = stop;
      } catch {
        if (active) setFailed(true);
      }
      try {
        const initial = await getActiveOverlaySnapshot();
        applySnapshot(initial);
      } catch {
        if (active && latestRevision.current < 0) setFailed(true);
      }
    })();

    void (async () => {
      try {
        const stop = await listenActiveOverlayAppearance((next) => {
          if (!active) return;
          receivedAppearanceEvent.current = true;
          setAppearance(next);
        });
        if (!active) {
          stop();
          return;
        }
        unlistenAppearance = stop;
      } catch {
        // Appearance updates are optional if event bridge is unavailable.
      }
      try {
        const initial = await getActiveOverlayAppearance();
        if (active && !receivedAppearanceEvent.current) setAppearance(initial);
      } catch {
        // Keep default appearance on IPC failure.
      }
    })();

    return () => {
      active = false;
      unlistenUpdate?.();
      unlistenAppearance?.();
    };
  }, []);

  function startResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    void (async () => {
      try {
        await beginActiveOverlayResize();
        await getCurrentWindow().startResizeDragging("SouthEast");
      } catch {
        // Ignore resize drag failures outside Tauri desktop runtime.
      }
    })();
  }

  const rows = snapshot?.rows ?? [];
  const machineName = snapshot?.machineName.trim() ?? "";
  const mainRows = rows.filter((row) => row.status !== "completed");
  const completedRows = rows.filter((row) => row.status === "completed");
  const online = snapshot?.onlineInstances ?? 0;
  const connecting = snapshot?.connectingInstances ?? 0;
  const unavailable = snapshot?.unavailableInstances ?? 0;
  const connectionState =
    online > 0
      ? "online"
      : connecting > 0
        ? "connecting"
        : unavailable > 0 || failed
          ? "disconnected"
          : "idle";

  return (
    <div
      className={`overlay-shell ${appearance.color ? "overlay-custom" : ""}`}
      style={overlayStyle(appearance)}
    >
      <header className="overlay-header" data-tauri-drag-region="deep">
        <span className="overlay-title">
          <span className={`connection-dot ${connectionState}`} aria-hidden="true" />
          <Activity aria-hidden="true" />
          {appearance.showMachineName && machineName && (
            <span className="overlay-machine-name" title={machineName}>
              {machineName}
            </span>
          )}
          {appearance.showMachineName && machineName && (
            <span className="overlay-title-separator" aria-hidden="true">
              ·
            </span>
          )}
          <strong>{t("overlayTitle")}</strong>
        </span>
        <button
          type="button"
          className="icon-button overlay-close"
          data-tauri-drag-region="false"
          aria-label={t("closeOverlay")}
          title={t("closeOverlay")}
          onClick={() => void closeActiveOverlay().catch(() => undefined)}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      {rows.length > 0 ? (
        <div className="overlay-body">
          {mainRows.length > 0 && (
            <ul className="overlay-list" aria-label={t("liveSessions")}>
              {mainRows.map((row) => {
                const worktree = shortWorktree(row.worktree);
                const title = row.title || t("untitled");
                const tone =
                  row.status === "running" ? "running" : row.status === "retry" ? "retry" : "ended";
                return (
                  <li key={`${row.instanceId}:${row.sessionId}`}>
                    <div className={`overlay-item ${tone}`}>
                      <button
                        type="button"
                        className="overlay-row"
                        onClick={() =>
                          void selectActiveOverlaySession(row.instanceId, row.sessionId).catch(
                            () => undefined,
                          )
                        }
                      >
                        <span className="overlay-row-main">
                          <span className="overlay-row-title">{title}</span>
                          {worktree && <span className="overlay-row-worktree">{worktree}</span>}
                        </span>
                        <span className="overlay-row-badges">
                          <span className={`live-badge status-${row.status}`}>
                            {t(OVERLAY_STATUS_KEYS[row.status])}
                          </span>
                          {row.shellRunning && (
                            <span className="live-badge shell-running-badge">
                              {t("shellRunning")}
                            </span>
                          )}
                          {row.tool && (
                            <span className="live-badge overlay-tool-badge mono">{row.tool}</span>
                          )}
                          {row.activeChildren > 0 && (
                            <span className="live-badge overlay-children-badge">
                              {t("overlayActiveChildren", { count: number(row.activeChildren) })}
                            </span>
                          )}
                        </span>
                      </button>
                      {!isOverlayRowActive(row.status) && row.removable === true && (
                        <button
                          type="button"
                          className="icon-button overlay-dismiss"
                          aria-label={t("dismissOverlayRow", { title })}
                          title={t("dismissOverlayRowHint")}
                          onClick={() =>
                            void dismissActiveOverlaySession(row.instanceId, row.sessionId).catch(
                              () => undefined,
                            )
                          }
                        >
                          <X aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {completedRows.length > 0 && (
            <section
              className="overlay-completed-section"
              aria-labelledby="overlay-completed-heading"
            >
              <div className="overlay-group-divider" id="overlay-completed-heading">
                <span>{t("overlayCompletedHeading", { count: number(completedRows.length) })}</span>
              </div>
              <ul
                className="overlay-list overlay-completed-list"
                aria-labelledby="overlay-completed-heading"
              >
                {completedRows.map((row) => {
                  const worktree = shortWorktree(row.worktree);
                  const title = row.title || t("untitled");
                  return (
                    <li key={`${row.instanceId}:${row.sessionId}`}>
                      <div className="overlay-item completed">
                        <div className="overlay-completed-banner">
                          <span className="overlay-completed-label">
                            <Check aria-hidden="true" />
                            {t("statusCompleted")}
                          </span>
                          {row.removable === true && (
                            <button
                              type="button"
                              className="icon-button overlay-dismiss overlay-completed-dismiss"
                              aria-label={t("dismissOverlayRow", { title })}
                              title={t("dismissOverlayRowHint")}
                              onClick={() =>
                                void dismissActiveOverlaySession(
                                  row.instanceId,
                                  row.sessionId,
                                ).catch(() => undefined)
                              }
                            >
                              <X aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="overlay-row overlay-completed-row"
                          onClick={() =>
                            void selectActiveOverlaySession(row.instanceId, row.sessionId).catch(
                              () => undefined,
                            )
                          }
                        >
                          <span className="overlay-row-main">
                            <span className="overlay-row-title">{title}</span>
                            {worktree && <span className="overlay-row-worktree">{worktree}</span>}
                          </span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <p className="overlay-empty" role="status">
          {failed || (online === 0 && unavailable > 0 && connecting === 0)
            ? t("overlayDisconnected")
            : online === 0 && connecting > 0
              ? t("connecting")
              : t("overlayEmpty")}
        </p>
      )}
      <button
        type="button"
        className="overlay-resize-grip"
        aria-label={t("resizeOverlay")}
        title={t("resizeOverlay")}
        onPointerDown={startResize}
      />
    </div>
  );
}
