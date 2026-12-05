import assert from "node:assert/strict";

/** Deterministic PostgREST/RPC boundary double. SQL concurrency itself is
 * separately exercised by the existing PGlite execution-fencing tests. */
export function studyJobDatabase() {
  const rows = new Map<string, any>();
  const calls: Array<{ name: string; args: any }> = [];
  let finalizationFails = false;
  const result = (data: any) => ({ data: data == null ? [] : [structuredClone(data)], error: null });
  const client: any = {
    from(table: string) {
      assert.equal(table, "study_reply_jobs");
      let action = "select", fields: any, single = false;
      const filters: Array<(row: any) => boolean> = [];
      const q: any = {
        select: () => q,
        eq: (k: string, v: any) => { filters.push(r => r[k] === v); return q; },
        is: (k: string, v: any) => { filters.push(r => (r[k] ?? null) === v); return q; },
        in: (k: string, values: any[]) => { filters.push(r => values.includes(r[k])); return q; },
        lt: (k: string, v: any) => { filters.push(r => r[k] < v); return q; },
        not: (k: string, _op: string, v: any) => { filters.push(r => (r[k] ?? null) !== v); return q; },
        update: (v: any) => { action = "update"; fields = v; return q; },
        insert: (v: any) => { action = "insert"; fields = v; return q; },
        delete: () => { action = "delete"; return q; },
        maybeSingle: () => { single = true; return q; },
        then: (resolve: any, reject: any) => Promise.resolve().then(() => {
          if (action === "insert") {
            if (rows.has(fields.id) || [...rows.values()].some(r => r.user_id === fields.user_id && r.mode === fields.mode
              && ["queued", "running", "needs_reconcile"].includes(r.status))) return { error: { code: "23505" } };
            rows.set(fields.id, { created_at: new Date().toISOString(), billing_status: "pending", ...structuredClone(fields) });
            return { data: structuredClone(rows.get(fields.id)), error: null };
          }
          const matched = [...rows.values()].filter(r => filters.every(f => f(r)));
          if (action === "update") matched.forEach(row => Object.assign(row, structuredClone(fields)));
          if (action === "delete") matched.forEach(row => rows.delete(row.id));
          return { data: single ? matched.length ? structuredClone(matched[0]) : null : structuredClone(matched), error: null };
        }).then(resolve, reject),
      };
      return q;
    },
    async rpc(name: string, args: any) {
      calls.push({ name, args });
      if (name === "start_study_reply_provider_with_reservation") {
        return { data: null, error: { code: "PGRST202", message: "Could not find the function public.start_study_reply_provider_with_reservation in the schema cache" }, status: 404 };
      }
      if (name === "reserve_provider_token_usage") return result({ ok: true, access_mode: "subscription", plan_key: "pro",
        quota_limit: 300, quota_used: 10, remaining: 290, topup_balance: 0, model_usage: {}, model_allowed: true,
        reservation_key: args.p_reservation_key, reserved_credits: args.p_reserved_credits, reason: null });
      if (name === "mark_deepseek_provider_started") return result({ ok: true, status: "provider_started" });
      if (name === "record_study_reply_provider_usage_if_owner") return result({ ok: true, status: "provider_completed" });
      if (name === "settle_study_reply_token_usage_if_owner") return result({ ok: true, status: "settled", charged_credits: 1,
        released_credits: 11, quota_used: 11, topup_balance: 0, used_count: 1, model_usage: { default: 1 } });
      if (name === "release_study_reply_token_usage_if_owner") return result({ ok: true, status: "released", released_credits: 12 });
      if (name === "cancel_study_reply_job" && !rows.has(args.p_job_id)) rows.set(args.p_job_id, {
        id: args.p_job_id, user_id: args.p_user_id, mode: args.p_mode, status: "failed", attempt_count: 0,
        billing_operation_id: args.p_job_id, billing_status: "not_required", cancel_requested_at: new Date().toISOString(),
        response: args.p_response, last_error_code: "study_job_cancelled", finished_at: new Date().toISOString(),
      });
      const row = rows.get(args.p_job_id);
      if (!row) return result(null);
      if (name === "lease_study_reply_dispatch") return result({ job_id: row.id });
      if (name === "cancel_study_reply_job") {
        if (row.user_id !== args.p_user_id) return result(null);
        row.cancel_requested_at ||= new Date().toISOString();
        if (row.status === "queued") Object.assign(row, { status: "failed", response: args.p_response, request_payload: null,
          billing_status: "not_required", finished_at: new Date().toISOString(), last_error_code: "study_job_cancelled" });
        return result(row);
      }
      if (name === "begin_study_reply_provider") {
        if (row.user_id !== args.p_user_id || row.attempt_count !== args.p_execution_attempt
          || row.status !== "running" || row.provider_started_at) return result(null);
        if (!row.cancel_requested_at) Object.assign(row, { provider_started_at: new Date().toISOString(),
          provider: args.p_provider, provider_model: args.p_provider_model });
        return result(row);
      }
      if (name === "claim_study_reply_job") {
        if (row.status !== "queued") return result(null);
        Object.assign(row, { status: "running", attempt_count: row.attempt_count + 1, started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() });
        return result(row);
      }
      if (args.p_execution_attempt !== undefined && row.attempt_count !== args.p_execution_attempt) return result(null);
      if (name === "persist_study_reply_provider_result") {
        Object.assign(row, { parsed_result: row.parsed_result || args.p_parsed_result, provider_usage: args.p_provider_usage,
          provider_usage_present: true, finish_reason: args.p_finish_reason, provider_request_id: args.p_provider_request_id,
          result_persisted_at: new Date().toISOString(), provider_completed_at: new Date().toISOString() });
      } else if (name === "mark_study_reply_billing_finalized") {
        if (row.billing_status === "pending") Object.assign(row, { billing_status: args.p_billing_status, billing_result: args.p_billing_result });
      } else if (name === "finalize_study_reply_job") {
        if (finalizationFails) return { data: null, error: new Error("simulated storage outage") };
        if (!["succeeded", "failed"].includes(row.status)) Object.assign(row, {
          status: args.p_failure_response ? "failed" : "succeeded", response: args.p_failure_response || args.p_response, request_payload: null,
          finished_at: new Date().toISOString(),
        });
      } else if (name !== "record_study_reply_finalization_attempt") throw new Error(`Unexpected RPC: ${name}`);
      return result(row);
    },
  };
  return { client, rows, calls, failFinalization: (value: boolean) => { finalizationFails = value; } };
}
