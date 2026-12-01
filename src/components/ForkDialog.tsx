import { GitFork } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Message, useLocale } from "../i18n/locale";
import type { UiMessage } from "../i18n/messages";
import { localTime } from "../lib/format";
import type { PreviewMessage, SessionSummary } from "../lib/types";

type Props = {
  readonly session: SessionSummary;
  readonly query: string;
  readonly messages: readonly PreviewMessage[];
  readonly nextBeforeSeq: number | null;
  readonly loadingPoints: boolean;
  readonly loadingMore: boolean;
  readonly pointsError: UiMessage | null;
  readonly pending: boolean;
  readonly error: UiMessage | null;
  readonly onQueryChange: (query: string) => void;
  readonly onCancel: () => void;
  readonly onLoadMore: () => void;
  readonly onRetryPoints: () => void;
  readonly onFork: (beforeMessageId: string | null, openNewSession: boolean) => void;
};

export function ForkDialog({
  session,
  query,
  messages,
  nextBeforeSeq,
  loadingPoints,
  loadingMore,
  pointsError,
  pending,
  error,
  onQueryChange,
  onCancel,
  onLoadMore,
  onRetryPoints,
  onFork,
}: Props) {
  const { t, locale } = useLocale();
  const [openNewSession, setOpenNewSession] = useState(true);
  const [selectedBoundary, setSelectedBoundary] = useState<string | null | undefined>();
  const hasSelection =
    selectedBoundary === null || messages.some(({ id }) => id === selectedBoundary);
  const panel = useRef<HTMLDivElement>(null);
  const fullButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    fullButton.current?.focus();
    const keepFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target))
        fullButton.current?.focus();
    };
    document.addEventListener("focusin", keepFocus);
    return () => {
      document.removeEventListener("focusin", keepFocus);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <div className="dialog-backdrop">
      <div
        ref={panel}
        className="delete-dialog fork-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fork-title"
        aria-describedby="fork-description"
        aria-busy={pending}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending) onCancel();
          if (event.key === "Tab") {
            const controls = Array.from(
              panel.current?.querySelectorAll<HTMLElement>(
                "input:not(:disabled), button:not(:disabled)",
              ) ?? [],
            );
            const first = controls[0];
            const last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            }
            if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 id="fork-title">{t("forkSession")}</h2>
        <p id="fork-description">
          {session.title || t("untitled")} — {t("forkExplanation")}
        </p>
        <input
          type="search"
          className="fork-search"
          aria-label={t("forkSearchLabel")}
          placeholder={t("forkSearchPlaceholder")}
          value={query}
          disabled={pending}
          onChange={(event) => {
            setSelectedBoundary((current) => (current === null ? null : undefined));
            onQueryChange(event.target.value);
          }}
        />
        <div className="fork-list">
          <button
            ref={fullButton}
            type="button"
            className="fork-option fork-option-full"
            disabled={pending}
            aria-pressed={selectedBoundary === null}
            onClick={() => setSelectedBoundary(null)}
          >
            <span className="fork-full-label">
              <GitFork aria-hidden="true" />
              <strong>{t("fullFork")}</strong>
            </span>
            <span className="fork-full-hint">{t("fullForkHint")}</span>
          </button>
          {messages.map((message) => (
            <button
              key={message.id}
              type="button"
              className="fork-option"
              disabled={pending}
              aria-pressed={selectedBoundary === message.id}
              onClick={() => setSelectedBoundary(message.id)}
            >
              <span className="fork-message-text">{message.text || t("noText")}</span>
              <time className="fork-time">{localTime(message.createdAt, locale)}</time>
            </button>
          ))}
          {!loadingPoints && !pointsError && messages.length === 0 && query.trim() !== "" && (
            <p className="fork-status" role="status">
              {t("forkNoMatches")}
            </p>
          )}
          {loadingPoints && (
            <p className="fork-status" role="status">
              {t("loadingForkPoints")}
            </p>
          )}
          {pointsError && (
            <div className="fork-points-error" role="alert">
              <span>
                {t("forkPointsFailed")} <Message message={pointsError} />
              </span>
              <button
                type="button"
                disabled={pending || loadingPoints || loadingMore}
                onClick={onRetryPoints}
              >
                {t("retryForkPoints")}
              </button>
            </div>
          )}
          {nextBeforeSeq !== null && !loadingPoints && (
            <button
              type="button"
              className="fork-load-more"
              disabled={pending || loadingMore}
              onClick={onLoadMore}
            >
              {t(loadingMore ? "loadingOlderMessages" : "loadOlderMessages")}
            </button>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            <Message message={error} />
          </p>
        )}
        <div className="dialog-actions">
          <label className="fork-open-option">
            <input
              type="checkbox"
              checked={openNewSession}
              disabled={pending}
              onChange={(event) => setOpenNewSession(event.target.checked)}
            />
            {t("openNewFork")}
          </label>
          {pending && (
            <span className="fork-pending" role="status">
              {t("forking")}
            </span>
          )}
          <button type="button" disabled={pending} onClick={onCancel}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={pending || !hasSelection}
            onClick={() => {
              if (hasSelection && selectedBoundary !== undefined) {
                onFork(selectedBoundary, openNewSession);
              }
            }}
          >
            {t("createFork")}
          </button>
        </div>
      </div>
    </div>
  );
}
