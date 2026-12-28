import { useEffect, useRef } from "react";
import { Message, useLocale } from "../i18n/locale";
import type { UiMessage } from "../i18n/messages";
import type { SessionSummary } from "../lib/types";

export type DeleteRequest = {
  readonly label: string;
  readonly path: string;
  readonly ids: readonly string[];
  readonly hiddenChildCount?: number;
  readonly includeDescendants?: boolean;
};

type Props = {
  readonly request: DeleteRequest;
  readonly pending: boolean;
  readonly error: UiMessage | null;
  readonly unselectedChildCount: number;
  readonly review: readonly SessionSummary[] | null;
  readonly scopeChanged: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
};

function groupByDirectory(sessions: readonly SessionSummary[], fallbackDirectory: string) {
  const groups = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const directory = session.directory || fallbackDirectory;
    const list = groups.get(directory);
    if (list) list.push(session);
    else groups.set(directory, [session]);
  }
  return Array.from(groups.entries());
}

export function DeleteDialog({
  request,
  pending,
  error,
  unselectedChildCount,
  review,
  scopeChanged,
  onCancel,
  onConfirm,
}: Props) {
  const { t, number } = useLocale();
  const reviewing = review !== null;
  const blocked = !reviewing && unselectedChildCount > 0 && Boolean(request.includeDescendants);
  const needsReview = !reviewing && unselectedChildCount > 0 && !blocked;
  const descendantCount =
    !reviewing && request.includeDescendants ? Math.max(0, request.ids.length - 1) : 0;
  const confirmLabel = reviewing
    ? "confirmCascadeDeletion"
    : needsReview
      ? "reviewDeletionScope"
      : descendantCount > 0
        ? "confirmDeletionWithChildren"
        : "confirmDeletion";
  const reviewGroups = reviewing ? groupByDirectory(review, t("pathUnavailable")) : [];
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    cancel.current?.focus();
    const keepFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) {
        panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
      }
    };
    document.addEventListener("focusin", keepFocus);
    return () => {
      document.removeEventListener("focusin", keepFocus);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    if (reviewing) cancel.current?.focus();
  }, [reviewing]);
  return (
    <div className="dialog-backdrop">
      <div
        ref={panel}
        className={reviewing ? "delete-dialog delete-dialog-review" : "delete-dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        aria-describedby="delete-description"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending) onCancel();
          if (event.key === "Tab") {
            const buttons = Array.from(
              panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
            );
            const first = buttons[0];
            const last = buttons.at(-1);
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
        <h2 id="delete-title">{t("deleteTitle", { title: request.label || t("untitled") })}</h2>
        <p id="delete-description">
          {blocked
            ? t("deleteBlockedByChildren", { count: number(unselectedChildCount) })
            : needsReview
              ? t("deleteNeedsReview", { count: number(unselectedChildCount) })
              : t("deleteExplanation", { count: number(request.ids.length) })}
          {!blocked && !needsReview && descendantCount > 0 && (
            <> {t("deleteIncludesDescendants", { count: number(descendantCount) })}</>
          )}
        </p>
        {!blocked && !needsReview && Boolean(request.hiddenChildCount) && (
          <p>{t("hiddenChildren", { count: number(request.hiddenChildCount ?? 0) })}</p>
        )}
        <p className="mono">{request.path}</p>
        {reviewing && reviewGroups.length > 0 && (
          <>
            <p id="delete-review-heading" className="delete-review-heading">
              {t("deleteReviewHeading", { count: number(review.length) })}
            </p>
            <section className="delete-review-list" aria-labelledby="delete-review-heading">
              {reviewGroups.map(([directory, sessions]) => (
                <div key={directory}>
                  <div className="delete-review-dir mono">{directory}</div>
                  <ul className="delete-review-sessions">
                    {sessions.map((session) => (
                      <li key={session.id}>{session.title || t("untitled")}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          </>
        )}
        {reviewing && scopeChanged && (
          <p className="error" role="alert">
            {t("deleteScopeChanged")}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            <Message message={error} />
          </p>
        )}
        <div className="dialog-actions">
          <button ref={cancel} type="button" disabled={pending} onClick={onCancel}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className={needsReview ? undefined : "delete-confirm"}
            disabled={pending || blocked || (reviewing && scopeChanged)}
            onClick={onConfirm}
          >
            {t(pending ? "deleting" : confirmLabel)}
          </button>
        </div>
      </div>
    </div>
  );
}
