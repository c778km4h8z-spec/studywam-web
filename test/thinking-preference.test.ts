import test from "node:test";
import assert from "node:assert/strict";
import { window } from "./support-dom.ts";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true, writable: true });
import {
  bindThinkingOwner,
  currentThinkingChoice,
  setThinkingChoice,
  thinkingForTurn,
} from "../src/ai/thinkingPreference.ts";

test("深度思考开关默认关闭，按账号记住上次选择", () => {
  localStorage.clear();
  bindThinkingOwner("user-a");
  assert.equal(currentThinkingChoice(), false);
  setThinkingChoice(true);
  bindThinkingOwner("user-b");
  assert.equal(currentThinkingChoice(), false, "另一个账号不受影响");
  bindThinkingOwner("user-a");
  assert.equal(currentThinkingChoice(), true, "切回来仍是上次的选择");
  bindThinkingOwner(null);
  assert.equal(currentThinkingChoice(), false, "未登录回到默认关闭");
});

test("每一轮按发送时记在学生消息上的选择；没有记录时用当前开关", () => {
  localStorage.clear();
  bindThinkingOwner("user-c");
  setThinkingChoice(false);
  const turn = [
    { role: "user", thinking: true },
    { role: "assistant" },
    { role: "user", thinking: true },
  ];
  assert.equal(thinkingForTurn(turn), true, "重试沿用这一轮发送时的设置，即使开关已关");
  assert.equal(thinkingForTurn([{ role: "user" }]), false);
  setThinkingChoice(true);
  assert.equal(thinkingForTurn([{ role: "user" }, { role: "assistant" }]), true);
  assert.equal(thinkingForTurn([{ role: "user", thinking: false }]), false);
});
