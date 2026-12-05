import { createStudyTiming, type StudyTiming, type StudyTimingEvent, type StudyTimingSink } from "../../shared/studyTiming.ts";

export function createTimingBuffer(limit = 500) {
  const events: StudyTimingEvent[] = [];
  return {
    push(event: StudyTimingEvent) {
      // Reconstruct the schema: never retain extra runtime properties.
      const { kind, version, requestId, spanId, runtime, stage, elapsedMs, outcome, durationMs, clockSource, durationOrigin, payloadBytes, retryCount } = event;
      events.push({ kind, version, requestId, spanId, runtime, stage, elapsedMs, outcome,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(payloadBytes === undefined ? {} : { payloadBytes }), ...(retryCount === undefined ? {} : { retryCount }),
        ...(clockSource ? { clockSource } : {}), ...(durationOrigin ? { durationOrigin } : {}) });
      if (events.length > limit) events.splice(0, events.length - limit);
    },
    export() { return JSON.stringify(events); },
    clear() { events.length = 0; },
  };
}
const buffer = createTimingBuffer();
declare global { interface Window {
  __studywamTimingExport?: () => StudyTimingEvent[];
  __studywamTimingClear?: () => void;
} }
function installTimingExport() {
  try {
    if (typeof window === "undefined" || typeof sessionStorage === "undefined" || sessionStorage.getItem("studywam:timing") !== "1") return;
    window.__studywamTimingExport = () => JSON.parse(buffer.export()) as StudyTimingEvent[];
    window.__studywamTimingClear = () => buffer.clear();
  } catch { /* Storage access can be denied. Diagnostics stay optional. */ }
}
installTimingExport();

/** Explicit opt-in. No network telemetry, content, tokens, or persistent traces. */
export function browserStudyTiming(sink?: StudyTimingSink): StudyTiming | undefined {
  try {
    if (!sink && (typeof sessionStorage === "undefined" || sessionStorage.getItem("studywam:timing") !== "1")) return;
  } catch { if (!sink) return; }
  if (!sink) installTimingExport();
  return createStudyTiming({ runtime: "browser", sink: sink || ((event) => { buffer.push(event); console.debug(event); }) });
}

// Bounded, ephemeral correlation only. No content, user ID, token or attachment
// bytes are retained or written to canonical history / IndexedDB / R2.
const messages = new Map<string, { trace: StudyTiming; expires: number }>();
export function registerMessageTiming(id: string | undefined, trace: StudyTiming | undefined) {
  if (!id || !trace) return;
  for (const [key, item] of messages) if (item.expires < Date.now()) messages.delete(key);
  if (messages.size >= 32) messages.delete(messages.keys().next().value!);
  messages.set(id, { trace, expires: Date.now() + 17 * 60_000 });
}
export function timingForMessages(items: Array<{ id?: string }>): StudyTiming | undefined {
  for (const message of [...items].reverse()) {
    const item = message.id ? messages.get(message.id) : undefined;
    if (item && item.expires > Date.now()) return item.trace;
  }
}
export async function timeLocalMessageSave<T>(id: string, fn: () => Promise<T>) {
  const trace = timingForMessages([{ id }]);
  return timeStudySave(trace, fn);
}

export function beginStudyTiming(): StudyTiming | undefined {
  const timing = browserStudyTiming();
  timing?.mark("send_click");
  return timing;
}
export async function timeStudySave<T>(trace: StudyTiming | undefined, fn: () => Promise<T>) {
  const result = trace ? await trace.timed("local_save", fn) : await fn();
  if (result !== false) trace?.mark("save_complete");
  return result;
}
