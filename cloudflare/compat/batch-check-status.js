import {
  getSupabaseAdminClient,
  requireAuthenticatedUser,
} from "./_lib/supabase.js";
import { UsageHttpError, timed } from "./_lib/deepseek-billing.js";
import {
  resolveBatchCheckWorkerOrigin,
  triggerWorker,
} from "./batch-check-submit.js";
import { logBatchCheckEvent } from "./_lib/batch-check-logging.js";
import { publicBatchCheckError } from "./_lib/batch-check-errors.js";

import { jobsServerCopy } from "../../shared/copy/serverJobs.ts";
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

const BATCH_CHECK_STALE_AFTER_MS = 13 * 60 * 1000;
const BATCH_CHECK_DISPATCH_MIN_INTERVAL_SECONDS = 10;

function json(statusCode, data) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(data) };
}

function headerValue(headers, name) {
  const target = name.toLowerCase();
  return Object.entries(headers || {}).find(([key]) => key.toLowerCase() === target)?.[1] || "";
}

function queryValue(event, name) {
  const direct = event.queryStringParameters?.[name];
  if (typeof direct === "string") return direct;
  const rawQuery = headerValue(event.headers, "x-netlify-query") || event.rawQuery || "";
  return new URLSearchParams(rawQuery).get(name) || "";
}

function validJobId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function timestampMs(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function shouldRecoverJob(row, nowMs) {
  // The provider receipt is already durable. Wake a worker immediately to
  // finish settlement/finalization instead of waiting for the normal stale
  // heartbeat window; the worker recovery path never calls the provider again.
  if (
    row.parsed_result
    && row.billing_status === "pending"
    && ["queued", "running"].includes(row.status)
  ) {
    return true;
  }
  if (row.status === "queued") {
    const lastDispatch = timestampMs(row.last_dispatched_at);
    return lastDispatch === null
      || nowMs - lastDispatch >= BATCH_CHECK_DISPATCH_MIN_INTERVAL_SECONDS * 1000;
  }
  if (row.status === "running") {
    const heartbeat = timestampMs(row.heartbeat_at || row.started_at || row.updated_at);
    return heartbeat !== null && nowMs - heartbeat >= BATCH_CHECK_STALE_AFTER_MS;
  }
  return false;
}

async function recoverStaleOrUncertainJob({
  client,
  row,
  event,
  fetchImpl,
  deploymentEnv,
  workerSecret,
  now,
}) {
  if (!shouldRecoverJob(row, now().getTime())) return;

  // 这个 lease 由数据库行锁保护，状态端可以被多个设备/轮询器同时触发，
  // 但只有一个请求能拿到本次重派发的租约。
  const { data, error } = await client.rpc("lease_batch_check_dispatch", {
    p_job_id: row.id,
    p_expected_status: row.status,
    p_expected_attempt: Number(row.attempt_count) || 0,
    p_min_interval_seconds: BATCH_CHECK_DISPATCH_MIN_INTERVAL_SECONDS,
  });
  if (error) {
    // 恢复失败不能覆盖原始任务状态；下一次轮询继续尝试，正常状态读取
    // 仍然应该成功返回给用户。
    logBatchCheckEvent("error", "status_dispatch_lease_failed", {
      jobId: row.id,
      mode: "batch_check",
      error,
    });
    return;
  }
  const leased = Array.isArray(data) ? data[0] : data;
  if (!leased) return;

  try {
    const workerUrl = `${resolveBatchCheckWorkerOrigin(event, deploymentEnv)}/.netlify/functions/batch-check-worker-background`;
    await triggerWorker(fetchImpl, row.id, workerUrl, workerSecret);
  } catch (dispatchError) {
    // 仍然保持同一个 jobId；下一次 status 轮询在 lease 间隔后会再试，
    // 不创建第二条任务，也不在无法判断是否到达 worker 时退款。
    logBatchCheckEvent("warn", "status_recovery_dispatch_uncertain", {
      jobId: row.id,
      mode: "batch_check",
      error: dispatchError,
    });
  }
}

async function finalizeDurableResult(client, row) {
  if (!row?.parsed_result || !row?.billing_operation_id) return row;
  const { data, error } = await client.rpc("finalize_batch_check_job", {
    p_job_id: row.id,
    p_billing_operation_id: row.billing_operation_id,
    p_execution_attempt: Number(row.attempt_count) || 0,
  });
  if (error) {
    logBatchCheckEvent("error", "status_finalization_retry_failed", {
      jobId: row.id,
      mode: "batch_check",
      error,
    });
    return row;
  }
  return Array.isArray(data) ? data[0] || row : data || row;
}

export function createBatchCheckStatusHandler({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  fetchImpl = fetch,
  deploymentEnv = process.env,
  workerSecret = String(process.env.BATCH_CHECK_WORKER_SECRET || "").trim(),
  now = () => new Date(),
} = {}) {
  return async (event) => {
    if (event.httpMethod !== "GET" && event.httpMethod !== "POST") {
      return json(405, { error: "Method not allowed" });
    }

    try {
      const client = getClient();
      const user = await requireUser(event, client);
      const jobId = queryValue(event, "jobId");
      if (jobId && !validJobId(jobId)) {
        throw new UsageHttpError(400, jobsServerCopy.badBatchJob, "invalid_job_id");
      }

      const baseFields = "id,status,result,error_reason,error_message,created_at,updated_at,started_at,finished_at,attempt_count,heartbeat_at,provider_started_at,provider_completed_at,last_error_code,dispatch_attempt_count,last_dispatched_at,parsed_result,billing_operation_id,billing_status";
      let { data, error } = await timed("batch_check_status", () => {
        let query = client
          .from("batch_check_jobs")
          // 普通轮询不读取 request_payload：里面可能含压缩图片 base64。
          // 只有无 jobId 的跨设备兜底发现任务时，才需要从 payload 取 subject。
          .select(jobId ? baseFields : `${baseFields},request_payload`)
          .eq("user_id", user.id);
        if (jobId) {
          return query.eq("id", jobId).maybeSingle();
        }
        return query
          .in("status", ["queued", "running"])
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
      });
      if (error) throw error;
      if (!data) {
        throw new UsageHttpError(404, jobsServerCopy.batchNotFound, "batch_check_not_found");
      }

      // Result + usage are already durable. This makes the final state repair
      // a cheap idempotent status-side retry rather than another model call.
      data = await finalizeDurableResult(client, data);

      await recoverStaleOrUncertainJob({
        client,
        row: data,
        event,
        fetchImpl,
        deploymentEnv,
        workerSecret,
        now,
      });

      return json(200, {
        jobId: data.id,
        status: data.status,
        result: data.result || null,
        error: data.error_reason
          ? { reason: data.error_reason, message: data.error_message || jobsServerCopy.batchUnavailable }
          : null,
        createdAt: data.created_at || null,
        updatedAt: data.updated_at || null,
        startedAt: data.started_at || null,
        finishedAt: data.finished_at || null,
        attemptCount: Number(data.attempt_count) || 0,
        heartbeatAt: data.heartbeat_at || null,
        providerStartedAt: data.provider_started_at || null,
        providerCompletedAt: data.provider_completed_at || null,
        lastErrorCode: data.last_error_code || null,
        dispatchAttemptCount: Number(data.dispatch_attempt_count) || 0,
        lastDispatchedAt: data.last_dispatched_at || null,
        subject: typeof data.request_payload?.subject === "string"
          ? data.request_payload.subject
          : null,
      });
    } catch (error) {
      logBatchCheckEvent("error", "status_request_failed", { error });
      const publicError = publicBatchCheckError(
        error,
        jobsServerCopy.batchStatusUnavailable
      );
      return json(publicError.statusCode, {
        error: publicError.message,
        reason: publicError.reason,
      });
    }
  };
}

export const handler = createBatchCheckStatusHandler();
