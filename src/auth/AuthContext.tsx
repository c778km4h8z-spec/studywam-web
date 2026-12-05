import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import { isSupabaseConfigured, supabase } from "./supabase.ts";
import {
  createSharedSessionRefresh,
  isRetryableAuthError,
  type AuthSessionRefreshOptions,
} from "./sessionRequest.ts";
import {
  hydrateSessionUser,
  preserveCurrentUserForSameSession,
} from "./canonicalSession.ts";
import { accountLocaleUpdate } from "../i18n/accountLocale.ts";
import { getLocale } from "../i18n/locale.ts";

interface AuthContextValue {
  configured: boolean;
  session: Session | null;
  user: User | null;
  accessToken: string;
  loading: boolean;
  recoveryMode: boolean;
  refreshSession: () => Promise<Session | null>;
  clearSession: () => void;
  finishRecovery: () => void;
  signOut: () => Promise<unknown> | undefined;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const RESUME_CHECK_THROTTLE_MS = 30_000;
const SESSION_HEALTH_CHECK_MS = 5 * 60 * 1000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const lastResumeCheckRef = useRef(0);

  // 普通检查读取 SDK 当前会话；请求收到 401 时 force=true，明确走 refresh token
  // 流程，避免把后台恢复前缓存的旧 access token 原样读回来。
  const loadSession = useCallback(async ({ force = false }: { force?: boolean } = {}) => {
    if (!supabase) return null;
    const result = force
      ? await supabase.auth.refreshSession()
      : await supabase.auth.getSession();
    const { data, error } = result;
    if (error) {
      if (force) {
        if (isRetryableAuthError(error)) {
          // iOS 恢复应用时网络可能还没回来；不要把一次临时失败当成退出登录。
          (error as { authRetryable?: boolean }).authRetryable = true;
        } else {
          setSession(null);
          setRecoveryMode(false);
        }
      }
      throw error;
    }
    const nextSession = data.session || null;
    setSession((currentSession) => preserveCurrentUserForSameSession(currentSession, nextSession));
    if (force && !nextSession) {
      setRecoveryMode(false);
    }
    return nextSession;
  }, []);
  const refreshSession = useMemo(
    // createSharedSessionRefresh 只对并发请求去重，透传的是 loadSession 的 Promise<Session|null>。
    () => createSharedSessionRefresh(loadSession) as unknown as (
      options?: AuthSessionRefreshOptions
    ) => Promise<Session | null>,
    [loadSession]
  );

  const clearSession = useCallback(() => {
    setSession(null);
    setRecoveryMode(false);
    // 401 后不仅要让 React 退出已登录界面，还要清掉 PWA 持久化的失效会话；
    // 否则应用重开时会再次读回同一枚 revoked token。
    if (supabase) {
      void supabase.auth.signOut({ scope: "local" }).catch(() => {});
    }
  }, []);

  // 已登录时把界面语言同步进账号资料，找回密码邮件按它选语言；失败不影响使用，下次打开再试。
  const syncedLocaleUserRef = useRef("");
  const sessionUser = session?.user;
  useEffect(() => {
    if (!supabase || !sessionUser?.id) return;
    const update = accountLocaleUpdate(sessionUser.user_metadata, getLocale());
    const key = `${sessionUser.id}:${getLocale()}`;
    if (!update || syncedLocaleUserRef.current === key) return;
    syncedLocaleUserRef.current = key;
    void supabase.auth.updateUser({ data: update }).catch(() => {});
  }, [sessionUser]);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    // 上面已经排除了未配置的情形；闭包内统一用这个本地引用，避免重复判空。
    const client = supabase;

    let active = true;
    let initialLoadFinished = false;
    const { data } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      setSession((currentSession) => (
        event === "USER_UPDATED"
          ? nextSession
          : preserveCurrentUserForSameSession(currentSession, nextSession)
      ));
      if (event === "PASSWORD_RECOVERY") setRecoveryMode(true);
      if (event === "SIGNED_OUT") setRecoveryMode(false);
      if (initialLoadFinished) setLoading(false);
    });

    const bootstrap = async () => {
      try {
        const nextSession = await refreshSession();
        if (!active || !nextSession) return;

        // getSession() is intentionally fast and local-first. Before the
        // first render, replace a possibly stale cached user with the
        // account-level user returned by the Auth server.
        const hydratedSession = await hydrateSessionUser(client.auth, nextSession);
        if (!active || !hydratedSession) return;
        setSession((currentSession) => {
          if (!currentSession || currentSession.access_token !== nextSession.access_token) {
            return currentSession;
          }
          if (currentSession.user?.id !== hydratedSession.user?.id) return currentSession;
          return { ...currentSession, user: hydratedSession.user };
        });
      } catch {
        // The existing session path remains available during a transient
        // account-service failure; resume/focus checks will retry later.
      } finally {
        if (active) {
          initialLoadFinished = true;
          setLoading(false);
        }
      }
    };
    void bootstrap();

    // iOS/PWA 页面在后台挂起后，自动刷新计时器可能暂停；回到前台、页面恢复、
    // 窗口重新获得焦点或网络恢复时主动检查，让 SDK 在 access token 到期前续期。
    const checkSessionOnResume = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastResumeCheckRef.current < RESUME_CHECK_THROTTLE_MS) return;
      lastResumeCheckRef.current = now;
      refreshSession().catch(() => {
        // 保留当前会话；下一次前台/联网事件或健康检查继续尝试。
      });
    };
    document.addEventListener("visibilitychange", checkSessionOnResume);
    window.addEventListener("pageshow", checkSessionOnResume);
    window.addEventListener("focus", checkSessionOnResume);
    window.addEventListener("online", checkSessionOnResume);
    const healthCheckTimer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refreshSession().catch(() => {});
    }, SESSION_HEALTH_CHECK_MS);

    return () => {
      active = false;
      data.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", checkSessionOnResume);
      window.removeEventListener("pageshow", checkSessionOnResume);
      window.removeEventListener("focus", checkSessionOnResume);
      window.removeEventListener("online", checkSessionOnResume);
      window.clearInterval(healthCheckTimer);
    };
  }, [refreshSession]);

  const value = useMemo<AuthContextValue>(
    () => ({
      configured: isSupabaseConfigured,
      session,
      user: session?.user || null,
      accessToken: session?.access_token || "",
      loading,
      recoveryMode,
      refreshSession,
      clearSession,
      finishRecovery: () => setRecoveryMode(false),
      // 「退出登录」只退出当前这台设备。Supabase 默认 scope 是 global，会把同一账号在
      // 其他手机/电脑/App 上的会话一起作废，表现为别的设备“过一会就被退出登录”。
      signOut: () => supabase?.auth.signOut({ scope: "local" }),
    }),
    [session, loading, recoveryMode, refreshSession, clearSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}

/** Optional for reusable draft previews rendered outside the application shell. */
export function useOptionalAuth(): AuthContextValue | null { return useContext(AuthContext); }
