import { useRef, useState } from "react";
import type { DeleteRequest } from "../components/DeleteDialog";
import type { UiMessage } from "../i18n/messages";
import { api, errorMessage } from "../lib/api";
import type { Catalog } from "../lib/types";

export function useDeletion(catalog: Catalog | null, replaceCatalog: (catalog: Catalog) => void) {
  const [request, setRequest] = useState<DeleteRequest | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const busy = useRef(false);
  const selectedIds = new Set(request?.ids);
  const unselectedChildCount = request
    ? (catalog?.sessions.filter(
        ({ id, parentId }) =>
          parentId !== null && selectedIds.has(parentId) && !selectedIds.has(id),
      ).length ?? 0)
    : 0;
  function ask(next: DeleteRequest) {
    if (!busy.current) {
      if (next.includeDescendants) {
        const children = new Map<string, string[]>();
        for (const { id, parentId } of catalog?.sessions ?? []) {
          if (parentId === null) continue;
          const siblings = children.get(parentId);
          if (siblings) siblings.push(id);
          else children.set(parentId, [id]);
        }
        const ids = new Set(next.ids);
        // Set iteration visits descendants added during the walk without revisiting IDs.
        for (const id of ids) {
          for (const childId of children.get(id) ?? []) ids.add(childId);
        }
        setRequest({ ...next, ids: [...ids] });
      } else {
        setRequest(next);
      }
      setError(null);
    }
  }
  function cancel() {
    if (!busy.current) {
      setRequest(null);
      setError(null);
    }
  }
  async function confirm() {
    if (!request || busy.current || unselectedChildCount > 0) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await api.deleteSessions(request.ids);
      replaceCatalog(result.catalog);
      if (result.errors.length > 0) {
        const remaining = request.ids.filter((id) =>
          result.catalog.sessions.some((session) => session.id === id),
        );
        setRequest({ ...request, ids: remaining });
        setError({ key: "deletionError", detail: result.errors.join("\n") });
      } else {
        setRequest(null);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { request, pending, error, unselectedChildCount, ask, cancel, confirm };
}
