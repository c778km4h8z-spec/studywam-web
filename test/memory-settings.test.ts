import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { DEFAULT_MEMORY_SETTINGS, effectiveMemorySettings, memorySettingsFromMetadata, parseMemorySettings, withoutTeammateMemory } from "../shared/memorySettings.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: MemorySettingsToggles } = await vite.ssrLoadModule("/src/memory/MemorySettingsToggles.tsx");
test.after(() => vite.close());

test("解析：没有设置、缺字段、类型不对都按默认值（两个都开）", () => {
  assert.deepEqual(DEFAULT_MEMORY_SETTINGS, { reference: true, generate: true });
  for (const metadata of [undefined, null, {}, "x", [], { memory_settings: null }, { memory_settings: "off" }, { memory_settings: [] }])
    assert.deepEqual(parseMemorySettings(metadata), { reference: true, generate: true });
  assert.deepEqual(parseMemorySettings({ memory_settings: { reference: false } }), { reference: false, generate: true });
  assert.deepEqual(parseMemorySettings({ memory_settings: { generate: false } }), { reference: true, generate: false });
  assert.deepEqual(parseMemorySettings({ memory_settings: { reference: "no", generate: 0 } }), { reference: true, generate: true });
  assert.deepEqual(parseMemorySettings({ memory_settings: { reference: false, generate: false, extra: 1 } }), { reference: false, generate: false });
});

test("生效值：不参考记忆时也不往里写", () => {
  assert.deepEqual(effectiveMemorySettings({ reference: true, generate: true }), { reference: true, generate: true });
  assert.deepEqual(effectiveMemorySettings({ reference: true, generate: false }), { reference: true, generate: false });
  assert.deepEqual(effectiveMemorySettings({ reference: false, generate: true }), { reference: false, generate: false });
  assert.deepEqual(memorySettingsFromMetadata({ memory_settings: { reference: false, generate: true } }), { reference: false, generate: false });
  assert.deepEqual(memorySettingsFromMetadata(undefined), { reference: true, generate: true });
});

test("去掉队友请求里的记忆：只去 ownState.memory 和 teacherMemory，其它字段原样保留", () => {
  const input = JSON.stringify({ discussion: [], ownState: { focus: "geometry", level: "L", learner: "R", memory: ["secret"] }, teacherMemory: ["old"], question: "q" });
  const messages = [{ role: "user", content: input }, { role: "assistant", content: "ok" }];
  const [stripped] = withoutTeammateMemory(messages);
  assert.deepEqual(JSON.parse(stripped.content as string), { discussion: [], ownState: { focus: "geometry", level: "L", learner: "R" }, question: "q" });
  assert.equal(withoutTeammateMemory(messages)[1], messages[1]);
  const parts = [{ role: "user", content: [{ type: "image", source: {} }, { type: "text", text: input }] }];
  const [withParts] = withoutTeammateMemory(parts);
  assert.doesNotMatch(JSON.stringify(withParts), /secret|old/);
  assert.equal((withParts.content as any[])[0], parts[0].content[0]);
  const plain = [{ role: "user", content: "just a question about ownState" }, { role: "user", content: "{broken ownState" }, { role: "user", content: '{"ownState":{"level":"x"}}' }];
  const same = withoutTeammateMemory(plain);
  plain.forEach((message, index) => assert.equal(same[index], message, "Unchanged messages are returned as they are"));
});

const settingsView = (value: { reference: boolean; generate: boolean }, onSave: (next: any) => Promise<void>) =>
  mount(() => React.createElement(MemorySettingsToggles, { value, onSave }));
const switchOf = (view: { findAll: (selector: string) => Element[] }, index: number) => view.findAll("input[role=switch]")[index] as HTMLInputElement;

test("开关：两行，各有标题和说明，用 aria-describedby 指向说明", async () => {
  const view = await settingsView({ reference: true, generate: true }, async () => {});
  try {
    const switches = view.findAll("input[type=checkbox][role=switch]") as HTMLInputElement[];
    assert.equal(switches.length, 2);
    assert.deepEqual(switches.map((el) => el.checked), [true, true]);
    assert.match(view.container.textContent || "", /参考记忆[\s\S]*从对话中记下新内容/);
    for (const el of switches) {
      const hint = window.document.getElementById(el.getAttribute("aria-describedby")!.split(" ")[0]);
      assert.ok(hint?.textContent, "说明文字存在");
      assert.equal(view.find(`label[for='${el.id}']`).textContent?.length! > 0, true);
    }
  } finally { view.unmount(); }
});

test("开关：点击保存整份设置，保存中不可点，保存后保持新值", async () => {
  const saves: unknown[] = [];
  let release: () => void = () => {};
  const view = await settingsView({ reference: true, generate: true }, (next) => { saves.push(next); return new Promise<void>((resolve) => { release = resolve; }); });
  try {
    await act(async () => { switchOf(view, 1).click(); });
    assert.deepEqual(saves, [{ reference: true, generate: false }]);
    assert.equal(switchOf(view, 1).checked, false, "保存中先显示新值");
    assert.deepEqual([switchOf(view, 0).disabled, switchOf(view, 1).disabled], [true, true], "保存中两个开关都不可点");
    await act(async () => { release(); });
    assert.deepEqual([switchOf(view, 0).disabled, switchOf(view, 1).disabled], [false, false]);
    assert.equal(switchOf(view, 1).checked, false);
    assert.equal(view.findAll("[role=status][aria-live=polite]").length, 0);
  } finally { view.unmount(); }
});

test("开关：保存失败恢复原值并显示错误；再次成功后错误消失", async () => {
  let fail = true;
  const view = await settingsView({ reference: true, generate: true }, async () => { if (fail) throw new Error("network"); });
  try {
    await act(async () => { switchOf(view, 0).click(); });
    assert.equal(switchOf(view, 0).checked, true, "失败后恢复原值");
    assert.match(view.find("[role=status][aria-live=polite]").textContent || "", /保存失败，请稍后重试/);
    fail = false;
    await act(async () => { switchOf(view, 0).click(); });
    assert.equal(switchOf(view, 0).checked, false);
    assert.equal(view.findAll("[role=status][aria-live=polite]").length, 0);
  } finally { view.unmount(); }
});

test("开关：参考记忆关闭时，记下新内容显示为关闭且不可点，并说明原因；重新打开后恢复原值", async () => {
  const saves: any[] = [];
  const view = await settingsView({ reference: true, generate: true }, async (next) => { saves.push(next); });
  try {
    await act(async () => { switchOf(view, 0).click(); });
    assert.deepEqual(saves[0], { reference: false, generate: true }, "原始的 generate 值保留");
    assert.equal(switchOf(view, 1).checked, false);
    assert.equal(switchOf(view, 1).disabled, true);
    assert.match(view.container.textContent || "", /打开「参考记忆」后才能使用/);
    assert.ok(switchOf(view, 1).getAttribute("aria-describedby")!.split(" ").length === 2);
    await act(async () => { switchOf(view, 0).click(); });
    assert.deepEqual(saves[1], { reference: true, generate: true });
    assert.equal(switchOf(view, 1).checked, true);
    assert.equal(switchOf(view, 1).disabled, false);
  } finally { view.unmount(); }
});

test("开关：账号里已存的值直接显示", async () => {
  const view = await settingsView({ reference: false, generate: true }, async () => {});
  try {
    assert.deepEqual([switchOf(view, 0).checked, switchOf(view, 1).checked], [false, false]);
    assert.equal(switchOf(view, 1).disabled, true);
  } finally { view.unmount(); }
});
