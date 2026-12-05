import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { aiErrorMessage, isRetryableAiError } from "../src/ai/studyApi.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(async () => { await vite.close(); });

test("发送冲突和结果丢失显示可点击的重试，原题图片与文字仍在", async () => {
  for (const reason of ["study_job_already_running", "study_job_interrupted", "study_job_wait_timeout"]) {
    let retries = 0;
    const conversation = [{ id: "u1", role: "user", displayText: "物理题的第一步", imageDataUrls: ["data:image/png;base64,cGhvdG8="] }];
    const context = { base: conversation, turnSubject: "physics", turnModel: "default" };
    const view = await mount(() => React.createElement(ChatMessages, {
      conversation, aiBusy: false, apiError: aiErrorMessage({ reason }),
      retryContext: isRetryableAiError({ reason }) ? context : null,
      onRetry: () => { retries++; }, MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
    }));
    try {
      const button = view.container.querySelector<HTMLButtonElement>(".msc-ai-error button");
      assert.equal(button?.textContent?.trim(), "重试"); assert.equal(button?.disabled, false);
      assert.match(view.container.textContent || "", /物理题的第一步/);
      assert.ok(view.container.querySelector('img[src="data:image/png;base64,cGhvdG8="]'));
      await view.click(".msc-ai-error button"); assert.equal(retries, 1);
      assert.deepEqual(context.base, conversation);
    } finally { view.unmount(); }
  }
});
