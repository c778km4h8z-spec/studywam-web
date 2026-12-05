import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { notionCopy as copy } from "../copy/notion.ts";
import type { NotionStatus } from "../../shared/notion.ts";
import { useFeatureAuth } from "../community/useFeatureAuth.ts";
import { assertNotionRequestCurrent, disconnectNotion, exportToNotion, fetchNotionStatus, startNotionConnect, type NotionRequestOptions } from "./notionApi.ts";
import { consumeNotionParam, notionReturnTo, type NotionCallbackNotice } from "./notionLogic.ts";

export type NotionConnectionState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; status: NotionStatus };

type Lifetime = { ownerId: string; controller: AbortController };
const messageOf = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : copy.actionFailed);
const aborted = (cause: unknown) => (cause as { name?: unknown })?.name === "AbortError";

/** Each mounted account owns its requests; token rotation does not reset that account's import work. */
export default function useNotionConnection() {
  const { user, accessToken, refreshSession } = useFeatureAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<NotionConnectionState>({ phase: "loading" });
  const [notice, setNotice] = useState<NotionCallbackNotice | null>(null);
  const [busy, setBusy] = useState<"" | "connect" | "export" | "disconnect">("");
  const [actionError, setActionError] = useState("");
  const [exportUrl, setExportUrl] = useState("");
  const authRef = useRef({ ownerId: user.id, accessToken, refreshSession });
  authRef.current = { ownerId: user.id, accessToken, refreshSession };
  const lifetimeRef = useRef<Lifetime | null>(null);

  const requestOptions = useCallback((): NotionRequestOptions => {
    const lifetime = lifetimeRef.current;
    if (!lifetime) throw new DOMException("Account changed", "AbortError");
    const isCurrent = () => lifetimeRef.current === lifetime && !lifetime.controller.signal.aborted
      && authRef.current.ownerId === lifetime.ownerId;
    const options = { ownerId: lifetime.ownerId, isCurrent, signal: lifetime.controller.signal,
      accessToken: authRef.current.accessToken, getSession: authRef.current.refreshSession };
    assertNotionRequestCurrent(options);
    return options;
  }, []);

  // Recreate on every effect setup too: StrictMode cleans up and sets up the same account twice.
  useEffect(() => {
    const lifetime = { ownerId: user.id, controller: new AbortController() };
    lifetimeRef.current = lifetime;
    setState({ phase: "loading" }); setNotice(null); setBusy(""); setActionError(""); setExportUrl("");
    return () => { lifetime.controller.abort(); if (lifetimeRef.current === lifetime) lifetimeRef.current = null; };
  }, [user.id]);

  const reloadWithOptions = useCallback(async (options: NotionRequestOptions) => {
    if (!options.accessToken) return;
    try {
      const status = await fetchNotionStatus(options);
      assertNotionRequestCurrent(options);
      setState({ phase: "ready", status });
      setExportUrl(status.exportPageUrl || "");
    } catch (cause) {
      if (!options.isCurrent() || options.signal?.aborted || aborted(cause)) return;
      setState(previous => previous.phase === "ready" ? previous : { phase: "error" });
    }
  }, []);
  const reload = useCallback(async () => {
    try { await reloadWithOptions(requestOptions()); } catch (cause) { if (!aborted(cause)) throw cause; }
  }, [reloadWithOptions, requestOptions]);

  useEffect(() => { void reload(); }, [reload, accessToken, user.id]);

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void reload(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  useEffect(() => {
    if (!new URLSearchParams(location.search).has("notion")) return;
    const { notice: found, cleanSearch } = consumeNotionParam(location.search);
    if (found) setNotice(found);
    navigate({ pathname: location.pathname, search: cleanSearch, hash: location.hash }, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);

  const run = useCallback(async <T,>(kind: "connect" | "export" | "disconnect",
    task: (options: NotionRequestOptions) => Promise<T>, apply: (value: T, options: NotionRequestOptions) => void | Promise<void>) => {
    let options: NotionRequestOptions;
    try { options = requestOptions(); } catch { return; }
    setBusy(kind); setActionError("");
    try {
      const value = await task(options);
      assertNotionRequestCurrent(options);
      await apply(value, options);
    } catch (cause) {
      if (options.isCurrent() && !options.signal?.aborted && !aborted(cause)) setActionError(messageOf(cause));
    } finally { if (options.isCurrent() && !options.signal?.aborted) setBusy(""); }
  }, [requestOptions]);

  const connect = useCallback(() => run("connect",
    options => startNotionConnect(notionReturnTo(location.pathname, location.search), options),
    ({ url }) => { window.location.assign(url); }), [run, location.pathname, location.search]);
  const exportNow = useCallback(() => run("export",
    async options => {
      try { return await exportToNotion(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", options); }
      catch (cause) { await reloadWithOptions(options); throw cause; }
    },
    async ({ pageUrl }, options) => { setExportUrl(pageUrl); await reloadWithOptions(options); }), [run, reloadWithOptions]);
  const disconnect = useCallback(() => run("disconnect", disconnectNotion,
    async (_result, options) => { setExportUrl(""); await reloadWithOptions(options); }), [run, reloadWithOptions]);

  return { state, notice, dismissNotice: () => setNotice(null), busy, actionError, exportUrl,
    connect, exportNow, disconnect, reload, requestOptions };
}
