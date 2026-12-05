import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
const vite = await createServer({ cacheDir: "node_modules/.vite-paper-library", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
test.after(() => vite.close());
test("书内章节各自分页，删除内容收回有效页，目录选择不重置别章页码", async () => {
 const { default: Chapters } = await vite.ssrLoadModule("/src/notebooks/NotebookChapterList.tsx");
 let items = Array.from({length: 24}, (_, i) => ({ id: `entry-${i}`, sectionId: i < 12 ? "a" : "b" }));
 const view = await mount(() => React.createElement(Chapters, { sections: [{ id: "a", name: "第一章" }, { id: "b", name: "第二章" }], items, resetKey: "all", focusId: "entry-11", render: (item: {id: string}) => React.createElement("p", {key:item.id}, item.id) }));
 try {
  await view.click('[aria-label="第一章分页"] button:first-child');
  await view.rerender();
  assert.match(view.find('[aria-label="第一章"]').textContent || "", /entry-0/);
  await view.click('[aria-label="第一章分页"] button:last-child');
  assert.match(view.find('[aria-label="第一章"]').textContent || "", /entry-10/);
  await view.click('.paper-book-directory button:nth-of-type(2)');
  await view.click('[aria-label="第二章分页"] button:last-child');
  assert.match(view.find('[aria-label="第二章"]').textContent || "", /entry-22/);
  assert.match(view.find('[aria-label="第一章"]').textContent || "", /entry-10/);
  items = items.filter(item => item.id !== "entry-10" && item.id !== "entry-11"); await view.rerender();
  assert.equal(view.findAll('[aria-label="第一章分页"]').length, 0);
  assert.match(view.find('[aria-label="第一章"]').textContent || "", /entry-0/);
 } finally { view.unmount(); }
});
test("点击单项复习只使用当前可执行列表中的原记录，锁定项不能绕过权益", async () => {
 const { default: useQueue } = await vite.ssrLoadModule("/src/review/useReviewQueueController.ts");
 const item = { id:"a", kind:"wrong", status:"active", locked:false, title:"题目", dueAt:"2026-09-24", subtitle:"", reviewAction:"wrong-practice", createdAt:"" };
 const available = [item];
 let api:any; function Probe() { api = useQueue({ownerId:"one", availableItems:available, startItems:available, onScore:async()=>true}); return React.createElement("button", {onClick:()=>api.start(item)}, "开始"); }
 const view = await mount(() => React.createElement(Probe));
 try { await view.click("button"); assert.equal(api.snapshot.currentItem.id,"a");
  await act(async () => { api.start({...item, id:"not-available", locked:false}); });
  assert.equal(api.snapshot.currentItem, null);
  await act(async () => { api.start({...item, title:"forged"}); });
  assert.equal(api.snapshot.currentItem.title, "题目"); } finally { view.unmount(); }
});
