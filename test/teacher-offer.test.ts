import test from "node:test";
import assert from "node:assert/strict";
import {
  OFFER_TTL_MS, deterministicUuid, offerOperationId, offerSecretFrom, signOffer, verifyOffer,
} from "../cloudflare/api/studentPlan/teacherOffer.ts";
import { decodeStudyStreamEvent, encodeStudyStreamEvent, STUDY_STREAM_EVENT_NAMES } from "../shared/studyStreamEvents.ts";
import { createStudyStreamingBody, type NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { SseParser } from "../shared/sse.ts";
import { parseStudyTurnRequest, STUDY_TURN_BODY_FIELDS } from "../shared/studyTurn.ts";
import {
  TEACHER_CONSENT_TOKEN_MAX, mergeTeacherFollowUps, teacherFollowUpsFrom, teacherOfferFrom, teacherToolKindOf,
} from "../shared/teacherTools.ts";

// Signed offers (docs/TEACHER_TOOLS_PLAN.md D-3, D-4), the new streaming events and the toolConsent request field.
// Offline: Web Crypto only, no network.

const SECRET = "offline-test-secret-not-a-real-key";
const USER = "40000000-0000-4000-8000-000000000001";
const OTHER = "40000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-10-24T08:00:00.000Z");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const offer = (extra: Partial<Parameters<typeof signOffer>[1]> = {}) =>
  signOffer(SECRET, { userId: USER, action: "insight_long_term_report", params: { subject: "math" }, now: NOW, ...extra });
const check = (token: unknown, extra: { userId?: string; now?: Date; secret?: string } = {}) =>
  verifyOffer(extra.secret ?? SECRET, token, { userId: extra.userId ?? USER, now: extra.now ?? NOW });

// ---------- the token ----------

test("an offer round-trips: the payload names the learner, action, arguments, a 30 minute expiry and a nonce", async () => {
  const { token, payload } = await offer({ action: "insight_batch_wrong_book", params: { count: 20 } });
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(token.length <= TEACHER_CONSENT_TOKEN_MAX);
  assert.equal(payload.e - NOW.getTime(), OFFER_TTL_MS);
  assert.equal(OFFER_TTL_MS, 30 * 60_000);
  const verified = await check(token);
  assert.deepEqual(verified, { ok: true, payload });
  assert.deepEqual(payload, { v: 1, u: USER, a: "insight_batch_wrong_book", p: { count: 20 }, e: payload.e, n: payload.n });
  assert.match(payload.n, /^[a-f0-9]{24}$/);
  assert.notEqual((await offer()).payload.n, (await offer()).payload.n, "a fresh nonce for every offer");
});

test("a token is refused when it was tampered with, signed with another key, made for someone else, or has expired", async () => {
  const { token } = await offer();
  const [segment, signature] = token.split(".");

  // Tampered payload: the learner asks for a bigger action with the same signature.
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(segment, "base64url").toString()), a: "insight_batch_wrong_book", p: { count: 30 } })).toString("base64url");
  assert.deepEqual(await check(`${forged}.${signature}`), { ok: false, reason: "bad_signature" });
  // Tampered signature, truncated token, another key.
  assert.deepEqual(await check(`${segment}.${signature.slice(0, -2)}AA`), { ok: false, reason: "bad_signature" });
  assert.deepEqual(await check(token.slice(0, -4)), { ok: false, reason: "bad_signature" });
  assert.deepEqual(await check(token, { secret: "another-secret" }), { ok: false, reason: "bad_signature" });
  // Someone else's token.
  assert.deepEqual(await check(token, { userId: OTHER }), { ok: false, reason: "wrong_user" });
  // Expiry is exclusive at the deadline.
  const last = new Date(NOW.getTime() + OFFER_TTL_MS - 1);
  assert.equal((await check(token, { now: last })).ok, true);
  assert.deepEqual(await check(token, { now: new Date(NOW.getTime() + OFFER_TTL_MS) }), { ok: false, reason: "expired" });
  assert.deepEqual(await check(token, { now: new Date(NOW.getTime() + 24 * 3_600_000) }), { ok: false, reason: "expired" });
});

test("verifying never throws, whatever the browser sends", async () => {
  const { token } = await offer();
  const badTokens: unknown[] = [undefined, null, 7, {}, [], "", ".", "a.b.c", "no-dot", "é.é", "!!!.???", `${"a".repeat(TEACHER_CONSENT_TOKEN_MAX)}.x`, token + token];
  for (const bad of badTokens) {
    const result = await check(bad);
    assert.equal(result.ok, false, String(bad));
    assert.ok(["malformed", "bad_signature"].includes((result as { reason: string }).reason), String(bad));
  }
  assert.equal((await check(token, { secret: "" })).ok, false, "no secret on the server verifies nothing");
});

test("a correctly signed payload that is not an offer is refused as malformed", async () => {
  const subtle = crypto.subtle;
  const base = await subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await subtle.sign("HMAC", base, new TextEncoder().encode("teacher-offer:v1"));
  const key = await subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = async (payload: unknown) => {
    const segment = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${segment}.${Buffer.from(await subtle.sign("HMAC", key, new TextEncoder().encode(segment))).toString("base64url")}`;
  };
  const good = { v: 1, u: USER, a: "generate_practice", p: {}, e: NOW.getTime() + 1000, n: "0123456789abcdef" };
  assert.equal((await check(await signed(good))).ok, true);
  for (const bad of [{ ...good, v: 2 }, { ...good, a: "insight_weak_knowledge" }, { ...good, p: [] }, { ...good, e: "soon" }, { ...good, n: "XYZ" }, "text", null]) {
    assert.deepEqual(await check(await signed(bad)), { ok: false, reason: "malformed" }, JSON.stringify(bad));
  }
});

test("the key comes from SUPABASE_SECRET_KEY, else SUPABASE_SERVICE_ROLE_KEY; STUDY_WORKER_SECRET is never used", async () => {
  assert.equal(offerSecretFrom({ SUPABASE_SECRET_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "b" }), "a");
  assert.equal(offerSecretFrom({ SUPABASE_SERVICE_ROLE_KEY: "b" }), "b");
  assert.equal(offerSecretFrom({}), "");
  assert.equal(offerSecretFrom({ STUDY_WORKER_SECRET: "fixed-constant" } as never), "");
  assert.equal(offerSecretFrom(undefined), "");
  // No secret: nothing can be signed and nothing verifies.
  await assert.rejects(() => signOffer("", { userId: USER, action: "generate_practice", params: {}, now: NOW }), /offer_secret_missing/);
  const { token } = await offer();
  assert.deepEqual(await verifyOffer("", token, { userId: USER, now: NOW }), { ok: false, reason: "malformed" });
});

test("the signing key is HMAC(secret, \"teacher-offer:v1\"), not the secret itself", async () => {
  const { token } = await offer({ nonce: "0123456789abcdef01234567" });
  const [segment, signature] = token.split(".");
  const subtle = crypto.subtle;
  const base = await subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await subtle.sign("HMAC", base, new TextEncoder().encode("teacher-offer:v1"));
  const derivedKey = await subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = Buffer.from(await subtle.sign("HMAC", derivedKey, new TextEncoder().encode(segment))).toString("base64url");
  assert.equal(signature, expected);
  const direct = Buffer.from(await subtle.sign("HMAC", base, new TextEncoder().encode(segment))).toString("base64url");
  assert.notEqual(signature, direct);
});

// ---------- deterministic ids ----------

test("deterministicUuid is stable, a version 5 layout UUID, and changes with any part", async () => {
  const a = await deterministicUuid(["teacher-insight:v1", USER, "weak_knowledge", null, "2026-10-24"]);
  assert.match(a, UUID);
  assert.equal(a, await deterministicUuid(["teacher-insight:v1", USER, "weak_knowledge", null, "2026-10-24"]));
  for (const changed of [
    ["teacher-insight:v1", OTHER, "weak_knowledge", null, "2026-10-24"],
    ["teacher-insight:v1", USER, "review_plan", null, "2026-10-24"],
    ["teacher-insight:v1", USER, "weak_knowledge", "math", "2026-10-24"],
    ["teacher-insight:v1", USER, "weak_knowledge", null, "2026-10-25"],
  ]) assert.notEqual(a, await deterministicUuid(changed));
  // Parts cannot run into each other.
  assert.notEqual(await deterministicUuid(["ab", "c"]), await deterministicUuid(["a", "bc"]));
});

test("the work a token authorizes is keyed by its nonce: replaying the token finds the same work, a new offer does not", async () => {
  const first = await offer();
  const second = await offer();
  const id = await offerOperationId(first.payload);
  assert.match(id, UUID);
  assert.equal(id, await offerOperationId((await check(first.token) as { payload: typeof first.payload }).payload), "a replayed token gives the same id");
  assert.notEqual(id, await offerOperationId(second.payload));
  assert.notEqual(id, await offerOperationId({ ...first.payload, u: OTHER }));
  assert.notEqual(id, await offerOperationId({ ...first.payload, a: "insight_batch_wrong_book" }));
});

// ---------- the events ----------

test("the new events are registered and decode back to what was sent", () => {
  for (const name of ["teacherTool", "offer", "followUp", "placement"]) assert.ok((STUDY_STREAM_EVENT_NAMES as readonly string[]).includes(name), name);
  const samples = {
    teacherTool: { status: "done", kind: "records" },
    offer: { token: "p.s", action: "generate_practice", costPoints: 5 },
    followUp: { items: [{ kind: "open_cards" }, { kind: "open_practice" }] },
    placement: { notebookId: "nb-9", studyMode: "ask" },
  } as const;
  for (const [name, data] of Object.entries(samples)) {
    const [parsed] = new SseParser().push(encodeStudyStreamEvent(name as "offer", data as never));
    assert.deepEqual(decodeStudyStreamEvent(parsed), { event: name, data }, name);
  }
});

test("a malformed new event is skipped as unknown, never a protocol error for the answer", () => {
  const sse = (event: string, data: unknown) => ({ event, data: typeof data === "string" ? data : JSON.stringify(data) });
  const unknown = (event: string) => ({ event: "unknown", name: event });
  assert.deepEqual(decodeStudyStreamEvent(sse("teacherTool", { status: "paused", kind: "records" })), unknown("teacherTool"));
  assert.deepEqual(decodeStudyStreamEvent(sse("teacherTool", { status: "done", kind: "web_search" })), unknown("teacherTool"));
  assert.deepEqual(decodeStudyStreamEvent(sse("offer", { token: "", action: "generate_practice", costPoints: 5 })), unknown("offer"));
  assert.deepEqual(decodeStudyStreamEvent(sse("offer", { token: "t", action: "insight_weak_knowledge", costPoints: 4 })), unknown("offer"));
  assert.deepEqual(decodeStudyStreamEvent(sse("offer", { token: "t", action: "generate_practice", costPoints: -1 })), unknown("offer"));
  assert.deepEqual(decodeStudyStreamEvent(sse("followUp", { items: [{ kind: "open_nothing" }] })), unknown("followUp"));
  assert.deepEqual(decodeStudyStreamEvent(sse("placement", { notebookId: "nb", studyMode: "sleep" })), unknown("placement"));
  assert.deepEqual(decodeStudyStreamEvent(sse("teacherTool", "not json")), null, "unparseable data stays a protocol error like recall");
  assert.equal(teacherOfferFrom({ token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX + 1), action: "generate_practice", costPoints: 5 }), null);
});

test("buttons are merged without repeats, capped, and only the shelf one carries a notebook", () => {
  assert.deepEqual(mergeTeacherFollowUps([{ kind: "open_report" }], [{ kind: "open_report" }, { kind: "open_cards" }]), [{ kind: "open_report" }, { kind: "open_cards" }]);
  assert.deepEqual(teacherFollowUpsFrom([{ kind: "open_shelf", notebookId: "nb-1" }, { kind: "open_shelf", notebookId: "nb-2" }, { kind: "open_shelf", notebookId: "nb-1" }]),
    [{ kind: "open_shelf", notebookId: "nb-1" }, { kind: "open_shelf", notebookId: "nb-2" }]);
  assert.deepEqual(teacherFollowUpsFrom({ kind: "open_report", notebookId: "nb-1" }), [{ kind: "open_report" }]);
  assert.deepEqual(teacherFollowUpsFrom([{ kind: "open_shelf", notebookId: "bad id!" }]), [{ kind: "open_shelf" }]);
  assert.deepEqual(teacherFollowUpsFrom("nope"), []);
  assert.equal(teacherFollowUpsFrom(["open_report", "open_cards", "open_practice", "open_shelf", "x"].map((kind) => ({ kind }))).length, 4);
  assert.deepEqual(teacherFollowUpsFrom([{ kind: "open_review" }]), [{ kind: "open_review" }]);
  assert.equal(teacherToolKindOf("insight_weak_knowledge"), "insight");
  assert.equal(teacherToolKindOf("learning_overview"), "records");
  assert.equal(teacherToolKindOf("web_search"), null);
  assert.equal(teacherToolKindOf("constructor"), null);
});

async function wire(deltas: NormalizedStreamDelta[]) {
  const body = createStudyStreamingBody({
    providerStream: async function* () { yield* deltas; },
    onComplete: async () => ({ usage: { remaining: 9 } }),
  });
  const text = await new Response(body).text();
  return new SseParser().push(text).map((event) => ({ event: event.event, data: JSON.parse(event.data) }));
}

test("the stream sends teacherTool, offer, placement and followUp events from the deltas, in order, and stores nothing of them", async () => {
  const events = await wire([
    { teacherTool: { status: "running", kind: "insight" } },
    { teacherTool: { status: "done", kind: "insight" } },
    { offer: { token: "p.s", action: "insight_long_term_report", costPoints: 8 } },
    { placement: { notebookId: "nb-1", studyMode: "review" } },
    { text: "Here is what I found." },
    { followUp: { items: [{ kind: "open_report" }] } },
    { followUp: { items: [] } },
    { finishReason: "stop", usage: { prompt_tokens: 1 } },
  ]);
  assert.deepEqual(events.map((event) => event.event), ["start", "teacherTool", "teacherTool", "offer", "placement", "delta", "followUp", "usage", "done"]);
  assert.deepEqual(events[3].data, { token: "p.s", action: "insight_long_term_report", costPoints: 8 });
  assert.deepEqual(events[6].data, { items: [{ kind: "open_report" }] });
  assert.equal(events.at(-1)!.data.result, undefined, "done carries no tool data");
});

// ---------- the request field ----------

test("toolConsent is a parsed turn field; a malformed one is read as absent so it can never cost the learner an answer", () => {
  assert.ok((STUDY_TURN_BODY_FIELDS as readonly string[]).includes("toolConsent"));
  const entry = { subjects: ["general"], modes: ["chat"], phases: ["default"] };
  const parse = (extra: Record<string, unknown>) => parseStudyTurnRequest({ subject: "general", mode: "chat", messages: [], ...extra }, entry);
  const turnOf = (extra: Record<string, unknown>) => { const result = parse(extra); assert.equal(result.ok, true); return (result as { turn: { toolConsent?: unknown } }).turn; };
  assert.deepEqual(turnOf({ toolConsent: { token: "abc.def" } }).toolConsent, { token: "abc.def" });
  assert.deepEqual(turnOf({ toolConsent: { token: "abc.def", extra: "dropped" } }).toolConsent, { token: "abc.def" });
  for (const bad of [null, "abc", 5, [], {}, { token: 5 }, { token: "" }, { token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX + 1) }]) {
    assert.equal(turnOf({ toolConsent: bad }).toolConsent, undefined, JSON.stringify(bad));
  }
  assert.equal("toolConsent" in turnOf({}), false);
  assert.deepEqual(turnOf({ toolConsent: { token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX) } }).toolConsent, { token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX) });
});
