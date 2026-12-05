import test from "node:test";
import assert from "node:assert/strict";
import { emptyClassroom, teammateGroupTurn, teammateInput } from "../shared/teammates.ts";
import { teammateGroupsAllowed } from "../src/teammates/teammateAccess.ts";

const payload = (value: unknown) => [{ role: "user", content: JSON.stringify(value) }];

test("a group turn is a peer round or one with two or more teammates besides the teacher", () => {
  assert.equal(teammateGroupTurn(payload({ question: "hi", participants: [{ id: "mate-1", name: "A" }, { id: "teacher", name: "T" }] })), false);
  assert.equal(teammateGroupTurn(payload({ question: "hi", participants: [{ id: "mate-1", name: "A" }, { id: "mate-2", name: "B" }] })), true);
  assert.equal(teammateGroupTurn(payload({ question: "hi", peerTurn: true })), true);
  assert.equal(teammateGroupTurn(payload({ question: "hi" })), false);
  assert.equal(teammateGroupTurn([{ role: "user", content: [{ type: "text", text: JSON.stringify({ participants: [{ id: "a" }, { id: "b" }] }) }] }]), true);
  assert.equal(teammateGroupTurn([{ role: "user", content: "not json" }]), false);
});

test("the payload the client builds is what the server reads", () => {
  const room = emptyClassroom();
  const build = (extra: Parameters<typeof teammateInput>[6]) => [{ role: "user", content: teammateInput("1+1", [], room, "hi", undefined, "mate-1" as never, extra) }];
  assert.equal(teammateGroupTurn(build({ participants: [{ id: "mate-1", name: "A" }, { id: "teacher", name: "T" }] })), false);
  assert.equal(teammateGroupTurn(build({ participants: [{ id: "mate-1", name: "A" }, { id: "mate-2", name: "B" }] })), true);
  assert.equal(teammateGroupTurn(build({ peerTurn: true })), true);
});

test("groups and more teammates: any paid plan, developers, local development and the all-free mode; not Free", () => {
  assert.equal(teammateGroupsAllowed({ effectivePlanKey: "free" }), false);
  for (const plan of ["max", "pro", "plus", "lifetime"]) assert.equal(teammateGroupsAllowed({ effectivePlanKey: plan }), true, plan);
  assert.equal(teammateGroupsAllowed({ effectivePlanKey: "free", unlocked: true }), true);
  assert.equal(teammateGroupsAllowed({ effectivePlanKey: "free", accessMode: "local_unlimited" }), true);
  assert.equal(teammateGroupsAllowed({ effectivePlanKey: "free" }, { allFreeMode: true }), true);
  assert.equal(teammateGroupsAllowed({ effectivePlanKey: "free" }, { isAdmin: true }), true);
  assert.equal(teammateGroupsAllowed(null), true, "not locked before the entitlement has loaded");
});

test("the server refuses a free account's group turn with 403 before any quota is touched, and lets a private turn through", async () => {
  const { createAskClaudeHandler } = await import("../cloudflare/api/ai/study-answer.js");
  const handler = (allowed: boolean, seen: string[]) => createAskClaudeHandler({ env: { DEEPSEEK_API_KEY: "offline" }, getClient: () => ({}),
    requireUser: async () => ({ id: "22222222-2222-4222-8222-222222222222", user_metadata: {} }), unlimitedMode: false,
    getProductMode: async () => "subscriptions",
    loadGroupChatAccess: async () => { seen.push("checked"); return allowed; },
    assertModeFeature: async () => { seen.push("billing"); throw Object.assign(new Error("stop here"), { statusCode: 499 }); } } as any);
  const body = (participants: unknown[]) => JSON.stringify({ subject: "math", mode: "chat", teammate: { version: 1, id: "mate-0000a002" },
    messages: [{ role: "user", content: JSON.stringify({ question: "hi", participants }) }] });
  const group = [{ id: "mate-0000a001", name: "A" }, { id: "mate-0000a002", name: "B" }];
  const seen: string[] = [];
  const refused = await handler(false, seen)({ httpMethod: "POST", body: body(group) });
  assert.equal(refused.statusCode, 403, String(refused.body));
  assert.match(String(refused.body), /teammate_groups_locked/);
  assert.deepEqual(seen, ["checked"], "nothing past the check ran");
  const paid: string[] = [];
  const allowed = await handler(true, paid)({ httpMethod: "POST", body: body(group) });
  assert.notEqual(allowed.statusCode, 403);
  const solo: string[] = [];
  await handler(false, solo)({ httpMethod: "POST", body: body([{ id: "mate-0000a002", name: "B" }, { id: "teacher", name: "T" }]) });
  assert.ok(!solo.includes("checked"), "a private turn is not checked");
});
