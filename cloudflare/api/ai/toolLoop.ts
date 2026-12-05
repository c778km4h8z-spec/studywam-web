import { createTeacherToolText, parseChoiceArguments } from "../../../shared/teacherToolText.ts";
import { PRESENT_CHOICES_TOOL } from "../../../shared/teacherTools.ts";
import { visibleStudyAnswer } from "../../../shared/studyAnswerText.ts";
import { mergeDeepSeekProviderUsage } from "../../../shared/tokenBilling.ts";

export type ToolCall = { id: string; name: string; arguments: string };
export type ToolDefinition = { type: string; function: { name: string; description?: string; parameters?: unknown } };
export type ToolOutcome = {
  forModel: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  requiresContinuation?: boolean;
  /**
   * This call finished the answer. The loop stops after it when the reply already has visible text.
   * With no visible text yet, one more pass runs with tools removed, so the answer is not empty, then stops.
   */
  endsAnswer?: boolean;
  /**
   * Provider usage of a model call the tool made for itself (the teacher's explanation check). The loop adds it to the answer's
   * cumulative usage, so it is settled together with the answer and never charged on its own. Leave it out when the call failed.
   */
  providerUsage?: Record<string, unknown> | null;
};
export type ToolExecutionContext = { signal: AbortSignal; timeoutMs: number };
export type ToolSession = { definitions: readonly ToolDefinition[]; execute: (call: ToolCall, context?: ToolExecutionContext) => Promise<ToolOutcome> };
export type ProviderDelta = {
  text?: string; reasoning?: string; usage?: Record<string, unknown> | null;
  finishReason?: string | null; providerRequestId?: string | null;
  toolCalls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
};
export type ProviderStream = (messages: unknown[], system: string, options: Record<string, unknown>) => AsyncIterable<ProviderDelta>;
export type ToolLoopDelta = Omit<ProviderDelta, "reasoning" | "toolCalls"> & {
  thinking?: boolean;
  toolPending?: ToolCall;
  toolResult?: { call: ToolCall; outcome: ToolOutcome };
};

/** This registry routes only advertised tools; authorization belongs to each executor. */
export function composeToolSessions(...sessions: ToolSession[]): ToolSession {
  const owners = new Map<string, ToolSession>();
  for (const session of sessions) for (const definition of session.definitions) {
    if (owners.has(definition.function.name)) throw new Error("duplicate_tool_definition");
    owners.set(definition.function.name, session);
  }
  return {
    definitions: sessions.flatMap(session => [...session.definitions]),
    execute: (call, context) => owners.get(call.name)?.execute(call, context)
      ?? Promise.resolve({ forModel: { ok: false, rejected: "unknown_tool" } }),
  };
}

/** One deadline and cumulative usage cover all provider passes and tool waits. */
export async function* streamWithTools({ stream, messages, system, options, session, now = Date.now,
  maxContinuations = 1, disableToolsOnFinalPass = false, finalPassDefinitions, completeAnswerMinChars = 60, initialUsage = null,
}: {
  stream: ProviderStream; messages: unknown[]; system: string; options: Record<string, unknown>;
  session: ToolSession; now?: () => number; maxContinuations?: number;
  /** Tools offered on the last pass instead of all of them (e.g. no more lookups, so the model must answer). */
  disableToolsOnFinalPass?: boolean; finalPassDefinitions?: readonly ToolDefinition[]; completeAnswerMinChars?: number;
  /** Usage already spent on this answer before the first pass (a check the caller ran up front); it joins the cumulative usage. */
  initialUsage?: Record<string, unknown> | null;
}): AsyncGenerator<ToolLoopDelta> {
  const startedAt = now();
  const total = Number(options.timeoutMs) || 0;
  const remaining = () => total > 0 ? Math.max(0, total - (now() - startedAt)) : 0;
  const signal = options.signal instanceof AbortSignal ? options.signal : undefined;
  let usage: Record<string, unknown> | null = initialUsage ? mergeDeepSeekProviderUsage(null, initialUsage) : null;
  let requestId: string | null = null;
  let text = "";
  let suppressTools = false;
  const extraMessages: unknown[] = [];
  const metadata: Record<string, unknown>[] = [];
  let finishReason: string | null = null;
  const continuations = Math.max(0, Math.min(4, Math.floor(maxContinuations)));

  const checkDeadline = () => {
    signal?.throwIfAborted();
    if (total > 0 && remaining() <= 0) throw Object.assign(new Error("tool_loop_timeout"), { reason: "provider_timeout" });
  };
  const execute = async (call: ToolCall): Promise<ToolOutcome> => {
    checkDeadline();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () => { controller.abort(); reject(signal?.reason || new Error("tool_loop_aborted")); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      if (total > 0) timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error("tool_loop_timeout"), { reason: "provider_timeout" }));
      }, remaining());
    });
    try {
      checkDeadline();
      return await Promise.race([session.execute(call, { signal: controller.signal, timeoutMs: remaining() }), interrupted]);
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
    }
  };
  try {
    for (let pass = 0; pass <= continuations; pass++) {
      checkDeadline();
      let passUsage: Record<string, unknown> | null = null;
      let reasoning = "";
      let passText = "";
      const calls = new Map<number, ToolCall>();
      let textualChoice: ToolCall | null = null;
      const advertised = suppressTools || (disableToolsOnFinalPass && pass === continuations) ? []
        : pass !== continuations ? session.definitions : finalPassDefinitions ?? session.definitions;
      const auditInvalid = () => console.info("[study-tool-text]", { code: "invalid_choices" });
      const filter = createTeacherToolText({ onRejected: auditInvalid, onCall: call => {
        if (!parseChoiceArguments(call.arguments)) {
          auditInvalid();
          return false;
        }
        if (!advertised.some(def => def.function.name === PRESENT_CHOICES_TOOL)) return false;
        textualChoice = { ...call, id: `text_choices_${pass}` };
        return true;
      } });
      try {
        for await (const delta of stream(messages, system, {
          ...options, timeoutMs: total > 0 ? remaining() : 0,
          tools: advertised,
          extraMessages: [...extraMessages],
        })) {
          if (delta.usage) passUsage = delta.usage;
          if (delta.providerRequestId) requestId = delta.providerRequestId;
          checkDeadline();
          if (delta.finishReason) finishReason = delta.finishReason;
          if (delta.reasoning) {
            reasoning += delta.reasoning;
            yield { thinking: true, providerRequestId: requestId };
          }
          for (const piece of delta.toolCalls || []) {
            const index = Number.isInteger(piece.index) ? piece.index as number : calls.size;
            if (index < 0 || index > 31) throw new Error("tool_call_limit");
            const call = calls.get(index) || { id: "", name: "", arguments: "" };
            if (piece.id) call.id = piece.id;
            if (piece.function?.name) call.name += piece.function.name;
            if (piece.function?.arguments) call.arguments += piece.function.arguments;
            if (call.arguments.length > 32_768 || call.name.length > 128) throw new Error("tool_arguments_limit");
            calls.set(index, call);
          }
          if (delta.text) {
            const clean = filter.push(delta.text);
            passText += clean;
            text += clean;
            if (clean) yield { text: clean, providerRequestId: requestId };
          }
        }
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error("provider_stream_failed");
        const providerUsage = (error as Error & { providerUsage?: Record<string, unknown> }).providerUsage;
        usage = mergeDeepSeekProviderUsage(usage, providerUsage || passUsage);
        throw error;
      }
      const tail = filter.finish();
      if (tail) { passText += tail; text += tail; yield { text: tail, providerRequestId: requestId }; }
      usage = mergeDeepSeekProviderUsage(usage, passUsage);
      if (!textualChoice && (finishReason !== "tool_calls" || !calls.size)) break;
      if (finishReason !== "stop" && finishReason !== "tool_calls") break;
      const ordered: ToolCall[] = textualChoice ? [textualChoice] : [...calls.entries()].sort(([a], [b]) => a - b)
        .map(([index, call]) => ({ ...call, id: call.id || `call_${index}` }));
      // A provider violating the final no-tools request cannot perform side effects.
      if (suppressTools || (disableToolsOnFinalPass && pass === continuations)) break;
      const results: Array<{ call: ToolCall; outcome: ToolOutcome }> = [];
      for (const call of ordered) {
        checkDeadline();
        yield { toolPending: call };
        const outcome = await execute(call);
        if (outcome.metadata) metadata.push(outcome.metadata);
        // A model call the tool made itself is part of this answer's cost: counted once, here, before anything can fail.
        if (outcome.providerUsage) usage = mergeDeepSeekProviderUsage(usage, outcome.providerUsage);
        yield { toolResult: { call, outcome } };
        checkDeadline();
        results.push({ call, outcome });
        if (outcome.endsAnswer && outcome.metadata?.choices) break;
      }
      const requiresContinuation = results.some(result => result.outcome.requiresContinuation);
      const endsAnswer = results.some(result => result.outcome.endsAnswer === true);
      const complete = Array.from(visibleStudyAnswer(passText).trim()).length >= completeAnswerMinChars;
      const visible = Array.from(visibleStudyAnswer(text).trim()).length;
      // endsAnswer waits for the learner. Text already on screen: stop now. Nothing visible yet: one tool-free
      // pass so the reply is not empty, then stop. The tool result is what that pass sees.
      const stopNow = endsAnswer ? visible > 0 || pass === continuations : !requiresContinuation && (complete || pass === continuations);
      if (stopNow) {
        finishReason = text.trim() ? "stop" : "tool_calls";
        break;
      }
      if (pass === continuations) break;
      extraMessages.push({ role: "assistant", content: passText,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        tool_calls: ordered.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
      }, ...results.map(({ call, outcome }) => ({ role: "tool", tool_call_id: call.id, content: JSON.stringify(outcome.forModel) })));
      finishReason = null;
      if (endsAnswer) suppressTools = true;
    }
    yield { usage, finishReason, providerRequestId: requestId };
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error("tool_loop_failed");
    Object.assign(error, { providerUsage: usage,
      providerRequestId: (error as Error & { providerRequestId?: string }).providerRequestId || requestId,
      ...(metadata.length ? { toolMetadata: metadata } : {}) });
    throw error;
  }
}
