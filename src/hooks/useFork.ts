import { useEffect, useRef, useState } from "react";
import type { UiMessage } from "../i18n/messages";
import { api, errorMessage } from "../lib/api";
import type { ForkResult, PreviewMessage, SessionSummary } from "../lib/types";

const SEARCH_DEBOUNCE_MS = 150;

export function useFork(
  onForked: (sourceId: string, result: ForkResult, openNewSession: boolean) => void,
) {
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [query, setQueryState] = useState("");
  const [messages, setMessages] = useState<readonly PreviewMessage[]>([]);
  const [nextBeforeSeq, setNextBeforeSeq] = useState<number | null>(null);
  const [loadingPoints, setLoadingPoints] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pointsError, setPointsError] = useState<UiMessage | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const busy = useRef(false);
  const loadSeq = useRef(0);
  const searchTimer = useRef<number | null>(null);

  function clearSearchTimer() {
    if (searchTimer.current !== null) {
      window.clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }

  useEffect(
    () => () => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    },
    [],
  );

  async function fetchPoints(
    sessionId: string,
    beforeSeq: number | null,
    activeQuery: string,
    append: boolean,
  ) {
    const seq = ++loadSeq.current;
    if (append) setLoadingMore(true);
    else setLoadingPoints(true);
    setPointsError(null);
    try {
      const page = await api.getForkPoints(sessionId, beforeSeq, activeQuery);
      if (loadSeq.current !== seq) return;
      setMessages((current) => (append ? [...current, ...page.messages] : page.messages));
      setNextBeforeSeq(page.nextBeforeSeq);
    } catch (failure) {
      if (loadSeq.current === seq) setPointsError(errorMessage(failure));
    } finally {
      if (loadSeq.current === seq) {
        setLoadingPoints(false);
        setLoadingMore(false);
      }
    }
  }

  function ask(next: SessionSummary) {
    if (busy.current) return;
    clearSearchTimer();
    setSession(next);
    setQueryState("");
    setMessages([]);
    setNextBeforeSeq(null);
    setPointsError(null);
    setError(null);
    void fetchPoints(next.id, null, "", false);
  }

  function setQuery(nextQuery: string) {
    if (!session || busy.current) return;
    clearSearchTimer();
    loadSeq.current += 1;
    setQueryState(nextQuery);
    setNextBeforeSeq(null);
    setPointsError(null);
    setLoadingMore(false);
    setLoadingPoints(true);
    const targetId = session.id;
    searchTimer.current = window.setTimeout(() => {
      searchTimer.current = null;
      void fetchPoints(targetId, null, nextQuery, false);
    }, SEARCH_DEBOUNCE_MS);
  }

  function cancel() {
    if (busy.current) return;
    clearSearchTimer();
    loadSeq.current += 1;
    setSession(null);
    setQueryState("");
    setLoadingPoints(false);
    setLoadingMore(false);
  }

  function loadMore() {
    if (!session || nextBeforeSeq === null || loadingPoints || loadingMore || busy.current) return;
    void fetchPoints(session.id, nextBeforeSeq, query, true);
  }

  function retryPoints() {
    if (!session || loadingPoints || loadingMore || busy.current) return;
    clearSearchTimer();
    const append = messages.length > 0 && nextBeforeSeq !== null;
    void fetchPoints(session.id, append ? nextBeforeSeq : null, query, append);
  }

  async function confirm(beforeMessageId: string | null, openNewSession: boolean) {
    if (!session || busy.current) return;
    const sourceId = session.id;
    clearSearchTimer();
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await api.forkSession(sourceId, beforeMessageId);
      loadSeq.current += 1;
      onForked(sourceId, result, openNewSession);
      setSession(null);
      setQueryState("");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return {
    session,
    query,
    messages,
    nextBeforeSeq,
    loadingPoints,
    loadingMore,
    pointsError,
    pending,
    error,
    ask,
    setQuery,
    cancel,
    loadMore,
    retryPoints,
    confirm,
  };
}
