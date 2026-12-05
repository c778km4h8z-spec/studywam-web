import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOptionalAuth } from "../auth/AuthContext.tsx";
import { supabase } from "../auth/supabase.ts";
import type { ProfilePatch } from "../../shared/studentPlan.ts";
import { studentPlanCopy as copy } from "../copy/studentPlan.ts";
import { STUDENT_PLAN_ENABLED } from "./studentPlanFeature.ts";
import { studentPlanRequest, type StudentPlan, type StudentPlanRequest, type StudentPlanResult } from "./studentPlanApi.ts";

export function useStudentPlan(enabled = STUDENT_PLAN_ENABLED) {
  const auth = useOptionalAuth();
  const accountId = enabled ? auth?.user?.id || "" : "";
  const scope = useMemo(() => ({ accountId, controller: new AbortController(), data: null as StudentPlan | null, read: 0 }), [accountId]);
  const current = useRef(scope);
  const authRef = useRef(auth);
  useEffect(() => { authRef.current = auth; }, [auth]);
  const [snapshot, setSnapshot] = useState({ scope, data: null as StudentPlan | null, loading: Boolean(accountId), error: "" });
  const active = useCallback(() => Boolean(scope.accountId) && current.current === scope && !scope.controller.signal.aborted, [scope]);
  const request = useCallback(async <P extends StudentPlanRequest>(payload: P): Promise<StudentPlanResult<P> | null> => {
    if (!active()) return null;
    const controller = scope.controller;
    const isCurrent = () => active() && scope.controller === controller;
    return studentPlanRequest(payload, {
      accessToken: authRef.current?.accessToken,
      signal: controller.signal,
      isCurrent,
      getSession: async options => {
        if (!isCurrent() || !supabase) return null;
        const { data, error } = options?.force ? await supabase.auth.refreshSession() : await supabase.auth.getSession();
        if (!isCurrent()) throw new DOMException("Stale student plan account", "AbortError");
        if (error) throw error;
        if (data.session && data.session.user.id !== scope.accountId) {
          // Auth events may lag the SDK: never clear or borrow a different account's session.
          throw Object.assign(new Error(copy.requestFailed), { authRetryable: true });
        }
        return data.session;
      },
      onAuthFailure: () => { if (isCurrent()) authRef.current?.clearSession(); },
    });
  }, [scope, active]);
  const refresh = useCallback(async () => {
    if (!active()) return null;
    const read = ++scope.read;
    setSnapshot(previous => ({ scope, data: scope.data, loading: true, error: previous.scope === scope ? previous.error : "" }));
    try {
      const data = await request({ action: "get" });
      if (data && active() && read === scope.read) {
        scope.data = data;
        setSnapshot({ scope, data: scope.data, loading: false, error: "" });
      }
      return data;
    } catch (error) {
      if (active() && read === scope.read) setSnapshot({ scope, data: scope.data, loading: false, error: copy.unavailable });
      throw error;
    }
  }, [scope, active, request]);
  useEffect(() => {
    // Only committed scopes own requests; a suspended render must not invalidate them.
    current.current = scope;
    if (scope.controller.signal.aborted) scope.controller = new AbortController();
    const controller = scope.controller;
    void refresh().catch(() => {});
    return () => { controller.abort(); };
  }, [scope, refresh]);
  const execute = useCallback(async <P extends StudentPlanRequest>(payload: P): Promise<StudentPlanResult<P> | null> => {
    const controller = scope.controller;
    const result = await request(payload);
    if (result && active() && scope.controller === controller) {
      // Preserve an acknowledged profile immediately, even if the follow-up GET fails.
      if (payload.action === "saveProfile" && scope.data && "profile" in result) {
        scope.data = { ...scope.data, profile: result.profile as StudentPlan["profile"] };
        setSnapshot({ scope, data: scope.data, loading: false, error: "" });
      }
      void refresh().catch(() => {});
    }
    return result;
  }, [request, active, scope, refresh]);
  const saveProfile = useCallback((patch: ProfilePatch) => execute({ action: "saveProfile", patch, revision: scope.data?.profile?.revision ?? null }), [execute, scope]);
  const visible = snapshot.scope === scope ? snapshot : { data: null, loading: Boolean(accountId), error: "" };
  return { ...visible, profile: visible.data?.profile ?? null, exams: visible.data?.exams ?? [], tasks: visible.data?.tasks ?? [], limits: visible.data?.limits ?? null, enabled, accountId, refresh, execute, saveProfile };
}
export type StudentPlanState = ReturnType<typeof useStudentPlan>;
