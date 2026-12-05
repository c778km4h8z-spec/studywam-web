import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";

const noop = () => {};
for (const mode of ["solve", "chat", "explain"] as const) {
  test(`combined ${mode}: a late recovery-store read after unmount cannot read history or restart network`, async () => {
    let release!: (records: unknown[]) => void;
    const blocked = new Promise<unknown[]>(resolve => { release = resolve; });
    let recoveryReads = 0, historyReads = 0, requests = 0;
    const owner = `unmount-recovery-${mode}`;
    const session = { id: `${mode}-session`, problem: "A question", subject: "math", createdAt: "2026-10-13T00:00:00Z" };
    const base = [{ id: "student", role: "user", displayText: "My question", apiContent: "My question", imageDataUrls: [] }];
    const record = { version: 1, ownerId: owner, id: "local-record", generationKey: "session:student", jobId: "11111111-1111-4111-8111-111111111111",
      mode, kind: "reply", state: "pending", sessionId: session.id, studentMessageId: "student", replyMessageId: "assistant",
      snapshot: { session, base, pending: base, subject: "math", model: "default", requestOptions: {}, problem: "A question", text: "My explanation",
        messages: base, question: "My question", feedback: "Check the step.", images: [], annotations: [], revisions: [] } };
    const loaded = await loadRuntimeHook<(deps: any) => any>(`src/${mode === "solve" ? "solve/useSolveSession" : mode === "chat" ? "chat/useChatThread" : "explain/useExplainSession"}.ts`, {
      "src/ai/studyApi.ts": { retryStudyReplyCancellations: async () => {}, askClaude: async () => {
        requests++; return { text: "A recovered answer", memory: [], reply: { apiContent: "A recovered answer", displayText: "A recovered answer", hasVisibleAnswer: true } };
      } },
      "src/ai/replyRecoveryStorage.ts": { listReplyRecoveries: async () => { recoveryReads++; return blocked; } },
      "src/localStudyStorage.ts": { readAllHistorySessionsRaw: async () => { historyReads++; return [{ ...session, messages: base }]; } },
    });
    const deps = { accessToken: "synthetic", user: { id: owner }, historyOwnerId: owner, historySessions: [], canPersistHistory: () => true,
      refreshSession: async () => ({ access_token: "synthetic" }), clearSession: noop, allFreeMode: true, isAdmin: false,
      authSessionMessage: "Expired", applyUsageResult: noop, onQuotaExhausted: noop, setSubscriptionNotice: noop,
      subject: "math", defaultSolveSubject: "math", defaultSubject: "math", handleSubjectChange: noop, handleTabChange: noop,
      maxImagesThisTurn: 4, problemText: "A question", setProblemText: noop, setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, makeSessionId: () => session.id,
      canPersistHistorySnapshot: () => true, persistHistorySnapshot: async () => true, persistChatHistory: async () => true, persistExplainHistory: async () => true,
      questionQueue: { pendingQuestions: [], selectedQuestionIds: [], doneIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
    };
    let view: Awaited<ReturnType<typeof mount>> | undefined;
    try {
      function Probe() { loaded.hook(deps); return null; }
      view = await mount(() => React.createElement(Probe));
      assert.equal(recoveryReads, 1, "the real recovery effect must be suspended in storage before unmount");
      view.unmount(); view = undefined;
      await act(async () => { release([record]); for (let n = 0; n < 16; n++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); });
      assert.equal(historyReads, 0, `a departing hook cannot continue recovery: ${JSON.stringify({ mode, historyReads, requests })}`);
      assert.equal(requests, 0, "unmount cannot create a new observer/admission/provider request");
    } finally { view?.unmount(); release([]); await loaded.close(); }
  });
}
