import {
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { useLocale } from "../i18n/locale";
import { isRecentlyActive } from "../lib/activity";
import { available, localTime, relativeTime } from "../lib/format";
import type { SessionSummary } from "../lib/types";
import type { MenuPosition } from "./SessionMenu";

type Props = {
  readonly session: SessionSummary;
  readonly now?: number;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onLaunch: (id: string) => void;
  readonly onMenu: (position: MenuPosition) => void;
  readonly onDelete?: ((id: string) => void) | undefined;
  readonly deleting?: boolean | undefined;
  readonly pinned?: boolean;
  readonly onTogglePin?: (id: string) => void;
  readonly hasChildren?: boolean;
  readonly branchExpanded?: boolean;
  readonly branchToggleDisabled?: boolean;
  readonly onToggleBranch?: (() => void) | undefined;
};
export function SessionRow({
  session,
  now = Date.now(),
  selected,
  onSelect,
  onLaunch,
  onMenu,
  onDelete,
  deleting,
  pinned,
  onTogglePin,
  hasChildren,
  branchExpanded,
  branchToggleDisabled,
  onToggleBranch,
}: Props) {
  const { t, locale, number, compact } = useLocale();
  const title = session.title || t("untitled");
  const recent = isRecentlyActive(session.updatedAt, now);
  const isChild = session.parentId !== null;
  return (
    <div
      className={`session-row ${isChild ? "child" : ""} ${recent ? "recent" : ""} ${selected ? "selected" : ""}`}
    >
      {hasChildren && onToggleBranch && (
        <button
          type="button"
          className="icon-button row-toggle"
          aria-label={t(branchExpanded ? "collapseChildren" : "expandChildren", { title })}
          aria-expanded={Boolean(branchExpanded)}
          aria-controls={`branch-${session.id}`}
          title={t(
            branchToggleDisabled
              ? "clearToCollapseBranch"
              : branchExpanded
                ? "collapseChildrenHint"
                : "expandChildrenHint",
          )}
          disabled={branchToggleDisabled}
          onClick={onToggleBranch}
        >
          {branchExpanded ? (
            <ChevronDown aria-hidden="true" />
          ) : (
            <ChevronRight aria-hidden="true" />
          )}
        </button>
      )}
      <button
        type="button"
        className="session-select"
        aria-label={t("selectSession", { title })}
        aria-pressed={selected}
        onClick={() => onSelect(session.id)}
        onDoubleClick={() => onLaunch(session.id)}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu({
            sessionId: session.id,
            x: event.clientX,
            y: event.clientY,
            invoker: event.currentTarget,
          });
        }}
        onKeyDown={(event) => {
          if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
            event.preventDefault();
            const bounds = event.currentTarget.getBoundingClientRect();
            onMenu({
              sessionId: session.id,
              x: bounds.left + 24,
              y: bounds.bottom,
              invoker: event.currentTarget,
            });
          }
        }}
      >
        <span className="row-icon">
          {selected ? (
            <Check aria-hidden="true" />
          ) : isChild ? (
            <CornerDownRight aria-hidden="true" />
          ) : (
            <MessageSquare aria-hidden="true" />
          )}
        </span>
        <span className="row-content">
          <span className="row-heading">
            <span className="row-title" title={session.title}>
              {title}
            </span>
            {recent && (
              <span className="recent-badge" title={t("recentActivityHint")}>
                {t("recentActivity")}
              </span>
            )}
          </span>
          <span className="row-meta">
            <span title={available(session.model, locale)}>{available(session.model, locale)}</span>
            <span>{t("messages", { count: number(session.messageCount) })}</span>
            {session.tokens !== null && (
              <span title={t("tokens", { count: number(session.tokens) })}>
                {t("tokens", { count: compact(session.tokens) })}
              </span>
            )}
          </span>
        </span>
        <time
          dateTime={new Date(session.updatedAt).toISOString()}
          title={localTime(session.updatedAt, locale)}
        >
          {relativeTime(session.updatedAt, locale)}
        </time>
      </button>
      {onTogglePin && (
        <button
          type="button"
          className="icon-button row-pin"
          aria-label={t(pinned ? "unpinSession" : "pinSession", { title })}
          aria-pressed={Boolean(pinned)}
          title={t(pinned ? "unpinHint" : "pinHint")}
          onClick={() => onTogglePin(session.id)}
        >
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          className="icon-button row-delete"
          aria-label={t("deleteSession", { title })}
          title={t("deleteHint")}
          disabled={deleting}
          onClick={() => onDelete(session.id)}
        >
          <Trash2 aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="icon-button row-more"
        aria-label={t("actionsFor", { title })}
        title={t("sessionActions")}
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          onMenu({
            sessionId: session.id,
            x: bounds.right,
            y: bounds.bottom,
            invoker: event.currentTarget,
          });
        }}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
    </div>
  );
}
