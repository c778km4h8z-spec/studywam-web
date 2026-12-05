import { useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import ChatPage from "../../src/chat/ChatPage.tsx";
import useChatThread from "../../src/chat/useChatThread.ts";
import MathText from "../../src/ui/MathText.tsx";
import { installKeyboardViewportSync } from "../../src/pwa/keyboardViewport.ts";
import { rememberConfirmedAttachments, setAttachmentReferenceCapability } from "../../src/ai/attachmentReferences.ts";
import { canonicalSession, contentHash, validateConversation } from "../../shared/conversationCloud.ts";
import { buildHistoryMessageRecords } from "../../src/history/historyPersistence.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
import "katex/dist/katex.min.css";

// Local acceptance fixture: production hook, API client, buffering, transcript,
// MathText and composer. Only transport/storage boundaries are fake. No real
// credentials, fetch passthrough, R2 mutation or provider call is possible here.
const owner = "p5-browser-fixture";
const token = `fixture.${btoa(JSON.stringify({ sub: owner }))}.not-a-real-token`;
const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
const hash = await contentHash(bytes);
const image = { mediaType: "image/png", base64, dataUrl: `data:image/png;base64,${base64}` };
const session = { id: "p5-browser-conversation", createdAt: "2026-09-16T00:00:00Z", title: "本地带图对话", problem: "图中问题", hadImage: true };
const history = [
  { id: "msg-fixture-user", role: "user", displayText: "这张合成图片用于本地验收。", imageObjects: [image], imageDataUrls: [image.dataUrl],
    apiContent: [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: base64 } }, { type: "text", text: "图中问题" }] },
  { id: "msg-fixture-first-answer", role: "assistant", displayText: "我们从图中的已知条件开始。", apiContent: "我们从图中的已知条件开始。", imageDataUrls: [] },
  ...Array.from({ length: 12 }, (_, n) => [
    { id: `msg-fixture-u${n}`, role: "user", displayText: `第 ${n + 1} 轮：请保留原图继续解释。`, apiContent: "请保留原图继续解释。", imageDataUrls: [] },
    { id: `msg-fixture-a${n}`, role: "assistant", displayText: "这是已经保存的合成历史，用于验证聊天滚动区域。", apiContent: "这是已经保存的合成历史，用于验证聊天滚动区域。", imageDataUrls: [] },
  ]).flat(),
];
const partial = "先看图中的角。对于 $x^2$，我们先保留这个关系。";
const ending = "\n\n再核对条件，最后得到 $x=2$。";
type Job = { id: string; status: string; channel?: ReadableStreamDefaultController<Uint8Array>; text: string; connected: boolean };
const jobs = new Map<string, Job>();
const savedConversations = new Map<string, any[]>();
let latest: Job | undefined;
let notify = () => {};
let saveFails = false;
const metrics = { submits: 0, generations: 0, connections: 0, inlineImages: 0, references: 0, statusReads: 0, saves: 0,
  savedSession: "", savedMessage: "", savedText: "", savedIncomplete: false, canonicalImageCount: 0, unexpected: 0 };
const emit = (job: Job, event: string, data: unknown) => {
  if (job.connected) job.channel?.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
};
const result = (job: Job) => ({ content: [{ type: "text", text: job.text }], usage: { remaining: 100 } });

setAttachmentReferenceCapability(owner, false);
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input), location.origin);
  if (url.pathname === "/api/study-reply-submit" && init.method === "POST") {
    const body = JSON.parse(String(init.body));
    metrics.submits++;
    for (const message of body.messages) for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "image") {
        if (block.source.type === "base64") metrics.inlineImages++;
        if (block.source.type === "study_attachment") metrics.references++;
      }
    }
    if (!jobs.has(body.jobId)) jobs.set(body.jobId, { id: body.jobId, status: "queued", text: "", connected: false });
    latest = jobs.get(body.jobId)!;
    notify();
    return Response.json({ jobId: latest.id, status: latest.status, transport: "stream" });
  }
  const job = jobs.get(url.searchParams.get("jobId") || "");
  if (job && url.pathname === "/api/study-reply-status") {
    metrics.statusReads++; notify();
    return Response.json({ jobId: job.id, status: job.status, transport: "stream",
      response: job.status === "succeeded" ? { statusCode: 200, body: JSON.stringify(result(job)) } : null });
  }
  if (job && url.pathname === "/api/study-reply-stream" && job.status === "queued") {
    metrics.connections++; metrics.generations++; job.status = "running";
    notify();
    return new Response(new ReadableStream<Uint8Array>({
      start(channel) { job.channel = channel; job.connected = true; emit(job, "start", { requestId: job.id }); },
      cancel() { job.connected = false; notify(); },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }
  metrics.unexpected++; notify();
  return Response.json({ error: "Local fixture blocked unexpected network request" }, { status: 500 });
};

const Page = ChatPage as unknown as ComponentType<Record<string, unknown>>;
const noop = () => {};
function Harness() {
  const [, render] = useState(0);
  notify = () => render(n => n + 1);
  const thread = useChatThread({ accessToken: token, refreshSession: async () => ({ access_token: token }),
    clearSession: noop, authSessionMessage: "本地模拟", applyUsageResult: noop, onQuotaExhausted: noop,
    makeSessionId: () => "p5-browser-new", confirmStop: (run: () => void) => run(),
    persistChatHistory: async (saved: any, messages: any[], current?: () => boolean) => {
      if (current && !current()) return false;
      metrics.saves++;
      if (saveFails) { notify(); return false; }
      const records = buildHistoryMessageRecords(messages);
      validateConversation({ schemaVersion: 1, imageMode: "text", assets: [], session: canonicalSession({ ...saved, messages: records }) });
      metrics.savedSession = saved.id; metrics.savedMessage = messages.at(-1)?.id || "";
      metrics.savedText = messages.at(-1)?.displayText || "";
      metrics.savedIncomplete = messages.at(-1)?.generationStatus === "incomplete";
      metrics.canonicalImageCount = messages.flatMap(m => m.imageDataUrls || []).length;
      savedConversations.set(saved.id, messages);
      notify(); return true;
    },
  });
  return <>
    <div className="msc-app" data-theme="day">
      <aside className="msc-desktop-sidebar">StudyWAM · 本地模拟</aside>
      <div className="msc-main-column"><main className="msc-page msc-page-session">
        <Page {...{ thread, theme: "day", greeting: "本地模拟图片流式", canUploadImages: false, maxImagesThisTurn: 4,
          imageBusy: false, onSelectImages: noop, onRemoveImage: noop, onOpenSubscription: noop,
          MathText, VoiceInputButton: () => null, UsageBlockedNotice: () => null, handleTabChange: noop }} />
      </main></div>
    </div>
    <details style={{ position: "fixed", top: 0, right: 0, zIndex: 999, width: "min(360px, 95vw)", maxHeight: "45vh", overflow: "auto", background: "white", border: "1px solid #777", padding: 8, font: "12px sans-serif" }}>
      <summary>本地 mock 控制与证据</summary>
      <button onClick={() => thread.resume(session, history)}>载入带图历史</button>
      <button onClick={() => thread.resume({ ...session, id: "p5-other-conversation" }, [
        { id: "msg-other-user", role: "user", displayText: "另一条对话", apiContent: "另一条对话", imageDataUrls: [] },
      ])}>切换到另一会话</button>
      <button onClick={() => { const saved = savedConversations.get(session.id); if (saved) void thread.resume(session, saved); }}>恢复已保存原会话</button>
      <button onClick={() => { setAttachmentReferenceCapability(owner, true); rememberConfirmedAttachments(owner, [{ hash, size: bytes.length, type: image.mediaType }]); }}>模拟 P4 图片已确认</button>
      <button onClick={() => { if (latest?.status === "running" && !latest.text) { latest.text = partial; emit(latest, "delta", { text: partial }); notify(); } }}>放行首段正文</button>
      <button onClick={() => {
        if (!latest || latest.status !== "running") return;
        const delta = latest.text ? ending : partial + ending; latest.text += delta;
        emit(latest, "delta", { text: delta }); latest.status = "succeeded";
        emit(latest, "done", { finishReason: "stop", result: result(latest) });
        if (latest.connected) latest.channel?.close(); latest.connected = false; notify();
      }}>完成原任务</button>
      <button onClick={() => { if (latest?.connected) { latest.channel?.close(); latest.connected = false; notify(); } }}>断开通道但任务仍运行</button>
      <label><input type="checkbox" checked={saveFails} onChange={e => { saveFails = e.target.checked; notify(); }} />模拟保存失败</label>
      <button onClick={() => thread.retry()}>重试原结果或保存</button>
      <output data-testid="p5-evidence"><pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify({ ...metrics,
        provider: latest?.status || "not-started", jobId: latest?.id || "", busy: thread.busy, conversationId: thread.sessionId,
        messageId: (thread.conversation as any[]).at(-1)?.id, visibleText: (thread.conversation as any[]).at(-1)?.displayText, error: thread.error,
      }, null, 2)}</pre></output>
    </details>
  </>;
}
installKeyboardViewportSync();
createRoot(document.getElementById("root")!).render(<Harness />);
