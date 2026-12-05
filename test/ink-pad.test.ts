import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount, window } from "./support-dom.ts";
import { createServer } from "vite";
import type RedoPreparation from "../src/solve/RedoPreparation.tsx";

// Canvas encoding is a browser primitive; the React event/callback chain remains real.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=", "base64");
Object.defineProperty(globalThis, "File", { value: window.File, configurable: true });
const drawCalls: string[] = [];
window.HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, {
  get: (_target, key) => () => { drawCalls.push(String(key)); }, set: () => true,
})) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;
let encodeFails = false;
window.HTMLCanvasElement.prototype.toBlob = callback => callback(encodeFails ? null : new window.Blob([png], { type: "image/png" }));
window.HTMLCanvasElement.prototype.setPointerCapture = () => {};
window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 500, right: 400, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });

async function pointer(canvas: Element, type: string, pointerType = "touch", pointerId = 1) {
  await act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 30, clientY: 60, button: 0 });
    Object.defineProperties(event, { pointerType: { value: pointerType }, pointerId: { value: pointerId } });
    canvas.dispatchEvent(event);
  });
}

test("redo paper Done sends a PNG through the existing file callback, with undo / clear / permission guards", async () => {
  const vite = await createServer({ configFile: false, envFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent" });
  const { default: Component } = await vite.ssrLoadModule("/src/solve/RedoPreparation.tsx") as { default: typeof RedoPreparation };
  let uploaded: File[] = [];
  let rejectUpload = false;
  let busy = false, allowed = true, imageCount = 0;
  const props = () => ({
    problemText: "Question", problemImages: [], redoTag: "Review", redoRecall: "", editingProblem: false,
    MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
    onChangeProblem: () => {}, onChangeRecall: () => {}, onToggleEdit: () => {}, onStart: () => {}, onBack: () => {}, onSwitch: () => {},
    busy, canUploadImages: allowed, maxImages: 1,
    recallImages: Array.from({ length: imageCount }, () => ({ dataUrl: "data:image/png;base64,eA==" })),
    onSelectRecallImages: (files: File[]) => { if (rejectUpload) throw new Error("upload failed"); uploaded = files; },
  });
  const view = await mount(() => React.createElement(Component, props()));
  const tool = (text: string) => {
    const button = view.findAll(".msc-ink-pad button").find(button => button.textContent === text);
    assert.ok(button, text); return button as HTMLButtonElement;
  };
  const click = async (text: string) => { await act(async () => { tool(text).click(); }); };
  try {
    await click("手写答题纸");
    assert.equal(tool("完成").disabled, true);
    assert.ok(drawCalls.includes("fillRect"), "opening the paper paints the full page once");
    drawCalls.length = 0;
    await pointer(view.find("canvas"), "pointerdown", "pen", 9);
    await pointer(view.find("canvas"), "pointermove", "pen", 9);
    assert.equal(drawCalls.includes("fillRect"), false, "down / move draw incrementally, no full-page replay");
    assert.ok(drawCalls.includes("arc") && drawCalls.includes("lineTo") && drawCalls.includes("stroke"));
    await pointer(view.find("canvas"), "pointerup", "pen", 9);
    await click("清空");
    assert.ok(drawCalls.includes("fillRect"), "clear still replays the whole page");
    for (const kind of ["touch", "pen", "mouse"]) {
      await pointer(view.find("canvas"), "pointerdown", kind);
      assert.equal(tool("完成").disabled, true);
      await pointer(view.find("canvas"), "pointermove", kind);
      await pointer(view.find("canvas"), "pointerup", kind);
    }
    await click("撤销");
    assert.equal(tool("完成").disabled, false);
    await click("清空");
    assert.equal(tool("完成").disabled, true);
    await pointer(view.find("canvas"), "pointerdown");
    await pointer(view.find("canvas"), "pointercancel");
    encodeFails = true;
    await click("完成");
    assert.match(view.html(), /答题纸未能导出/);
    assert.equal(uploaded.length, 0);
    encodeFails = false;
    rejectUpload = true;
    await click("完成");
    assert.match(view.html(), /答题纸未能导出/);
    assert.equal(uploaded.length, 0);
    assert.equal(tool("完成").disabled, false);
    rejectUpload = false;
    await click("完成");
    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0]!.type, "image/png");
    const url = await new Promise<string>(resolve => {
      const reader = new window.FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(uploaded[0]!);
    });
    assert.match(url, /^data:image\/png;base64,iVBOR/);
    assert.equal(view.findAll("canvas").length, 0);
    busy = true; await view.rerender(); assert.equal(tool("手写答题纸").disabled, true);
    busy = false; imageCount = 1; await view.rerender(); assert.equal(tool("手写答题纸").disabled, true);
    allowed = false; await view.rerender(); assert.equal(view.findAll(".msc-ink-pad").length, 0);
  } finally { encodeFails = false; view.unmount(); await vite.close(); }
});
