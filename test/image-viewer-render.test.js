import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";

test("图片缩略图使用可访问的放大查看触发器，而不是把原图撑进对话", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: ImageViewer } = await vite.ssrLoadModule("/src/ui/ImageViewer.tsx");
    const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.jsx");
    const viewerSource = await readFile(new URL("../src/ui/ImageViewer.tsx", import.meta.url), "utf8");
    const Text = ({ text }) => React.createElement("span", null, text);
    const image = "data:image/jpeg;base64,thumbnail";

    const trigger = renderToString(
      React.createElement(ImageViewer, {
        src: image,
        alt: "题目图片 1",
        label: "题目图片 1",
      }),
    );
    assert.match(trigger, /class="msc-image-viewer-trigger"/);
    assert.match(trigger, /aria-label="放大查看题目图片 1"/);
    assert.match(trigger, /aria-haspopup="dialog"/);
    assert.doesNotMatch(trigger, /msc-image-lightbox/);
    assert.match(viewerSource, /createPortal\(lightbox, appRoot\)/);
    assert.match(viewerSource, /className="msc-image-lightbox-image"/);
    assert.match(viewerSource, /title=\{uiCopy\.collapseImage\}/);

    const chat = renderToString(
      React.createElement(ChatMessages, {
        conversation: [{ role: "user", displayText: "（补充图片）", imageDataUrls: [image] }],
        aiBusy: false,
        apiError: "",
        apiErrorRefunded: false,
        retryContext: null,
        onRetry: () => {},
        MathText: Text,
      }),
    );
    // V2 Phase 2：气泡换成 Working Line 转录，类名随渲染器一起改名；
    // 这里仍然断言"缩略图 + 可访问的放大触发器"这一行为本身没有退化。
    assert.match(chat, /msc-line-images/);
    assert.match(chat, /msc-line-image-viewer/);
    assert.match(chat, /class="msc-image-viewer-trigger[^"]*"/);
    // 无障碍名称跟着上下文走：这里这张图属于"提交的题目"
    assert.match(chat, /放大查看题目所附图片 1/);
    // 原图只能作为放大触发器内部的缩略图出现，不得被直接撑进对话
    const triggerBlocks = chat.match(/<button[^>]*msc-image-viewer-trigger[\s\S]*?<\/button>/g) || [];
    assert.equal(triggerBlocks.length, 1, "缩略图没有包在可访问的放大触发器里");
    assert.match(triggerBlocks[0], /<img\b/);
    const outsideTriggers = chat.replace(/<button[^>]*msc-image-viewer-trigger[\s\S]*?<\/button>/g, "");
    assert.doesNotMatch(outsideTriggers, /<img\b/, "对话里还有触发器之外的裸图片");
  } finally {
    await vite.close();
  }
});
