import { useRef, useState } from "react";
import type { DeleteRequest } from "../components/DeleteDialog";
import type { UiMessage } from "../i18n/messages";
import { api, errorMessage } from "../lib/api";
import type { Catalog, SessionSummary } from "../lib/types";

function extraDescendants(sessions: Catalog["sessions"], seedIds: readonly string[]) {
  const children = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    if (session.parentId === null) continue;
    const siblings = children.get(session.parentId);
    if (siblings) siblings.push(session);
    else children.set(session.parentId, [session]);
  }
  const ids = new Set(seedIds);
  const extra: SessionSummary[] = [];
  // Iterating the Set also visits descendants added during the walk.
  for (const id of ids) {
    for (const child of children.get(id) ?? []) {
      if (ids.has(child.id)) continue;
      ids.add(child.id);
      extra.push(child);
    }
  }
  return extra;
}

export function useDeletion(catalog: Catalog | null, replaceCatalog: (catalog: Catalog) => void) {
  const [request, setRequest] = useState<DeleteRequest | null>(null);
  const [review, setReview] = useState<readonly SessionSummary[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const busy = useRef(false);
  const extra = request ? extraDescendants(catalog?.sessions ?? [], request.ids) : [];
  const currentExtra = new Map(extra.map(({ id, directory }) => [id, directory]));
  const currentIds = review ? new Set(catalog?.sessions.map(({ id }) => id)) : null;
  const scopeChanged = Boolean(
    review &&
      (extra.length !== review.length ||
        review.some(({ id, directory }) => currentExtra.get(id) !== directory) ||
        request?.ids.some((id) => !currentIds?.has(id))),
  );
  const reviewedRequest =
    request && review
      ? { ...request, ids: [...request.ids, ...review.map(({ id }) => id)] }
      : request;
  function ask(next: DeleteRequest) {
    if (!busy.current) {
      setRequest(
        next.includeDescendants
          ? {
              ...next,
              ids: [
                ...next.ids,
                ...extraDescendants(catalog?.sessions ?? [], next.ids).map(({ id }) => id),
              ],
            }
          : next,
      );
      setReview(null);
      setError(null);
    }
  }
  function cancel() {
    if (!busy.current) {
      setRequest(null);
      setReview(null);
      setError(null);
    }
  }
  async function confirm() {
    if (!request || !reviewedRequest || busy.current || scopeChanged) return;
    if (!review && extra.length > 0) {
      if (!request.includeDescendants) {
        setReview(extra);
        setError(null);
      }
      return;
    }
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await api.deleteSessions(reviewedRequest.ids);
      replaceCatalog(result.catalog);
      if (result.errors.length > 0) {
        const remaining = request.ids.filter((id) =>
          result.catalog.sessions.some((session) => session.id === id),
        );
        if (!review) setRequest({ ...request, ids: remaining });
        setError({ key: "deletionError", detail: result.errors.join("\n") });
      } else {
        setRequest(null);
        setReview(null);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return {
    request: reviewedRequest,
    pending,
    error,
    unselectedChildCount: extra.length,
    review,
    scopeChanged,
    ask,
    cancel,
    confirm,
  };
}
