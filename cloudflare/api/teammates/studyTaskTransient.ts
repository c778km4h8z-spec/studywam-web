/** A submit whose outcome is unknown must reconnect to the same durable job. */
export class TransientStudyTaskError extends Error {
  readonly transientStudyTask = true;
  constructor(message: string) { super(message); this.name = "TransientStudyTaskError"; }
}

export function isTransientStudyTaskError(cause: unknown): boolean {
  return cause instanceof TransientStudyTaskError;
}

/** Only recognized transport failures are uncertain; arbitrary handler bugs are not. */
export function isStudyTaskTemporaryError(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const error = cause as { statusCode?: number; status?: number; name?: string; code?: string; message?: string };
  const status = Number(error.statusCode || error.status);
  if (status) return status >= 500;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  if (["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH"].includes(error.code || "")) return true;
  return cause instanceof TypeError && /fetch|network/i.test(error.message || "");
}
