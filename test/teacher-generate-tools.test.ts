import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { streamWithStudyTools, type TeacherConsentRun } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderDelta } from "../cloudflare/api/ai/toolLoop.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { createChargeBudget } from "../cloudflare/api/studentPlan/insightTools.ts";
import {
  GENERATE_TOOL_DEFINITIONS, createGenerateToolSession, silentGenerateJobId, type GenerateToolsInput, type JobSubmit,
} from "../cloudflare/api/studentPlan/generateTools.ts";
import { createGenerationJobSubmitters } from "../cloudflare/api/studentPlan/generationJobs.ts";
import { createTeacherShelf } from "../cloudflare/api/studentPlan/shelfBindings.ts";
import { SHELF_TOOL_RULES } from "../cloudflare/api/studentPlan/shelfTools.ts";
import { TEACHER_TOOL_RULES, generateToolRules, teacherToolRules } from "../cloudflare/api/studentPlan/teacherToolRules.ts";
import { buildTeacherTools, type BuildTeacherToolsInput } from "../cloudflare/api/studentPlan/teacherTools.ts";
import { offerOperationId, signOffer } from "../cloudflare/api/studentPlan/teacherOffer.ts";
import { createStudentPlanLoader, type StudentPlanLoaderInput } from "../cloudflare/api/studentPlan/turn.ts";
import { CARD_CREDIT_COST, CARD_SUBJECTS } from "../shared/cardGeneration.ts";
import { PRACTICE_CREDIT_COST } from "../shared/practiceGeneration.ts";
import { PRODUCT_MODES } from "../shared/productMode.ts";
import type { NormalizedStreamDelta } from "../shared/studyStreaming.ts";

// Teacher card / practice tools and the shelf wiring (docs/TEACHER_TOOLS_PLAN.md B2). Doubles only: no model, no database, no points.

const SECRET = "offline-test-secret-not-a-real-key";
const USER = "40000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-10-24T08:00:00.000Z");
const NEXT = new Date("2026-10-25T08:00:00.000Z");
const ZONE = "Asia/Shanghai";
const PAID = { aiCardGeneration: true, aiPracticeGeneration: true };
const ROW = {
  local_id: "q1", subject: "math",
  payload: { problem: "Find x", chapter: "Algebra", category: "signs", images: ["data:image/png;base64,aaaa"] },
};

type Stored = { body: Record<string, unknown> };
function jobs() {
  const cards: Stored[] = [];
  const practice: Stored[] = [];
  const submit = (list: Stored[]): JobSubmit => async (body) => {
    list.push({ body });
    return { statusCode: 202, data: { job: { id: body.id } } };
  };
  return { cards, practice, submitCard: submit(cards), submitPractice: submit(practice) };
}

function reader(rows: Record<string, unknown>[] = [ROW]) {
  return {
    async readPage(_userId: string, spec: { localId?: string; notebookId?: string; types?: string[] }) {
      return rows.filter((row) => {
        if (spec.localId && row.local_id !== spec.localId) return false;
        if (spec.notebookId) {
          const payload = row.payload as { notebookId?: string } | undefined;
          if (payload?.notebookId !== spec.notebookId) return false;
        }
        return true;
      });
    },
  };
}

function session(over: Partial<GenerateToolsInput> = {}) {
  const made = jobs();
  const budget = over.budget ?? createChargeBudget();
  const offers = over.offers ?? createChargeBudget();
  const input: GenerateToolsInput = {
    userId: USER, features: PAID, allFree: false, offerSecret: SECRET, budget, offers, records: reader(),
    submitCard: made.submitCard, submitPractice: made.submitPractice, now: () => NOW, timeZone: ZONE, ...over,
  };
  return { session: createGenerateToolSession(input), made, budget, offers, input };
}

const names = (target: { definitions: readonly { function: { name: string } }[] }) =>
  target.definitions.map((definition) => definition.function.name);

async function call(tools: { execute: (call: { id: string; name: string; arguments: string }) => Promise<{ forModel: Record<string, unknown>; metadata?: Record<string, unknown> }> }, name: string, args: unknown) {
  return tools.execute({ id: "c1", name, arguments: JSON.stringify(args) });
}

test("card and practice tools are strict; each ability unlocks its own tool", () => {
  assert.deepEqual(Object.keys(GENERATE_TOOL_DEFINITIONS), ["generate_cards", "generate_practice"]);
  for (const definition of Object.values(GENERATE_TOOL_DEFINITIONS)) {
    assert.equal((definition.function.parameters as { additionalProperties: unknown }).additionalProperties, false);
  }
  assert.deepEqual(names(session().session), ["generate_cards", "generate_practice"]);
  assert.deepEqual(names(session({ features: { aiCardGeneration: true } }).session), ["generate_cards"]);
  assert.deepEqual(names(session({ features: { aiPracticeGeneration: true } }).session), ["generate_practice"]);
  assert.deepEqual(names(session({ features: {} }).session), []);
  assert.deepEqual(names(session({ features: {}, offerSecret: "" }).session), []);
  assert.deepEqual(names(session({ features: PAID, offerSecret: "" }).session), ["generate_cards"]);
  assert.deepEqual(names(session({ features: {}, allFree: true, offerSecret: "" }).session), ["generate_cards", "generate_practice"]);
  assert.equal(CARD_CREDIT_COST, 3);
  assert.equal(PRACTICE_CREDIT_COST, 5);
});

test("silent cards submit once, with cloud text and no images, and the same day reuses the job id", async () => {
  const { session: tools, made, budget } = session();
  const first = await call(tools, "generate_cards", { questionIds: ["q1"] });
  assert.equal(first.forModel.ok, true);
  assert.equal(first.forModel.queued, true);
  assert.equal(made.cards.length, 1);
  assert.equal(made.practice.length, 0);
  const body = made.cards[0].body;
  assert.equal(body.action, "submit");
  assert.equal(body.subject, CARD_SUBJECTS[0]);
  assert.equal(body.chapter, "Algebra");
  assert.equal(body.count, 3);
  const sources = body.sources as Array<{ id: string; problem: string; images: unknown[] }>;
  assert.deepEqual(sources, [{ id: "q1", problem: "Find x", chapter: "Algebra", images: [] }]);
  assert.equal(JSON.stringify(body).includes("base64"), false);
  const expected = await silentGenerateJobId({
    userId: USER, action: "generate_cards",
    params: { questionIds: ["q1"], count: 3, difficulty: null }, day: "2026-10-24",
  });
  assert.equal(body.id, expected);
  assert.equal(budget.taken(), 1);
  assert.deepEqual((first.metadata as { followUp: unknown }).followUp, [{ kind: "open_cards" }]);

  const again = await call(tools, "generate_cards", { questionIds: ["q1"] });
  assert.deepEqual(again.forModel, { ok: false, rejected: "limit_reached" });
  assert.equal(made.cards.length, 1, "a second job in the same answer is not submitted");

  const two = reader([
    ROW,
    { local_id: "q2", subject: "math", payload: { problem: "Find y", chapter: "Algebra", category: "signs" } },
  ]);
  const reversed = session({ records: two });
  await call(reversed.session, "generate_cards", { questionIds: ["q2", "q1"] });
  const flipped = session({ records: two });
  await call(flipped.session, "generate_cards", { questionIds: ["q1", "q2"] });
  assert.equal(reversed.made.cards[0].body.id, flipped.made.cards[0].body.id);
  assert.deepEqual(
    (reversed.made.cards[0].body.sources as Array<{ id: string }>).map((source) => source.id),
    ["q1", "q2"],
  );

  const tomorrow = session({ now: () => NEXT });
  await call(tomorrow.session, "generate_cards", { questionIds: ["q1"] });
  assert.notEqual(tomorrow.made.cards[0].body.id, body.id);

  const taken = createChargeBudget();
  taken.tryTake();
  const blocked = session({ budget: taken });
  const refused = await call(blocked.session, "generate_cards", { questionIds: ["q1"] });
  assert.equal(refused.forModel.rejected, "limit_reached");
  assert.equal(blocked.made.cards.length, 0);
});

test("practice asks first and does not submit or take the charging slot; Start queues one job", async () => {
  const { session: tools, made, budget, offers } = session();
  const asked = await call(tools, "generate_practice", { questionIds: ["q1"], count: 2, difficulty: "harder" });
  assert.deepEqual(asked.forModel, { ok: false, needs_confirmation: true, costPoints: PRACTICE_CREDIT_COST });
  assert.equal(made.practice.length, 0);
  assert.equal(made.cards.length, 0);
  assert.equal(budget.taken(), 0);
  assert.equal(offers.taken(), 1);
  const offer = (asked.metadata as { offer: { token: string; action: string; costPoints: number } }).offer;
  assert.equal(offer.action, "generate_practice");
  assert.equal(offer.costPoints, 5);

  const secondAsk = await call(tools, "generate_practice", { questionIds: ["q1"] });
  assert.equal(secondAsk.forModel.rejected, "limit_reached");
  assert.equal(offers.taken(), 1);

  const fresh = session();
  const askedAgain = await call(fresh.session, "generate_practice", { questionIds: ["q1"], count: 2, difficulty: "harder" });
  const token = (askedAgain.metadata as { offer: { token: string } }).offer.token;
  const built = await buildTeacherTools(buildInput({
    jobs: { submitCard: fresh.made.submitCard, submitPractice: fresh.made.submitPractice },
    records: fresh.input.records, consentToken: token,
  }));
  assert.equal(built.consent?.kind, "practice");
  const done = await built.consent!.run!();
  assert.equal(done.ok, true);
  assert.equal(fresh.made.practice.length, 1);
  assert.equal(fresh.made.practice[0].body.action, "submit");
  assert.equal(fresh.made.practice[0].body.difficultyStrategy, "harder");
  assert.equal(fresh.made.practice[0].body.count, 2);
  assert.deepEqual(done.followUps, [{ kind: "open_practice" }]);
  assert.match(done.section, /practice was queued/);
  assert.match(done.section, /not finished yet/);
  assert.doesNotMatch(done.section, /generate_practice/);
  const { payload } = await signOffer(SECRET, {
    userId: USER, action: "generate_practice",
    params: { questionIds: ["q1"], count: 2, difficulty: "harder" }, now: NOW,
  });
  // The id comes from the offer nonce, so a second Start with the same token is the same job.
  const replay = session();
  const signed = await signOffer(SECRET, {
    userId: USER, action: "generate_practice",
    params: { questionIds: ["q1"], count: 2, difficulty: "harder" }, now: NOW, nonce: payload.n,
  });
  const firstRun = await replay.session.runConsented(signed.payload);
  const secondRun = await session({ budget: createChargeBudget() }).session.runConsented(signed.payload);
  assert.equal(firstRun.forModel.jobId, await offerOperationId(signed.payload));
  assert.equal(secondRun.forModel.jobId, firstRun.forModel.jobId);
  assert.equal(payload.a, "generate_practice");
});

test("a practice token without job wiring is ignored; a downgrade or a failed lookup does not run", async () => {
  const ignored = await buildTeacherTools(buildInput({
    consentToken: (await signOffer(SECRET, { userId: USER, action: "generate_practice", params: { questionIds: ["q1"], count: 3, difficulty: "similar" }, now: NOW })).token,
  }));
  assert.equal(ignored.consent, undefined);

  const made = jobs();
  const lost = await buildTeacherTools(buildInput({
    features: {}, jobs: made,
    consentToken: (await signOffer(SECRET, { userId: USER, action: "generate_practice", params: { questionIds: ["q1"], count: 3, difficulty: "similar" }, now: NOW })).token,
  }));
  assert.equal(lost.consent?.run, undefined);
  assert.equal(lost.consent?.kind, "practice");
  assert.match(lost.consent!.section!, /no longer has that ability/);
  assert.equal(made.practice.length, 0);

  const unknown = await buildTeacherTools(buildInput({
    features: null, jobs: made,
    consentToken: (await signOffer(SECRET, { userId: USER, action: "generate_practice", params: { questionIds: ["q1"], count: 3, difficulty: "similar" }, now: NOW })).token,
  }));
  assert.equal(unknown.consent?.run, undefined);
  assert.match(unknown.consent!.section!, /temporary problem/);
  assert.equal(made.practice.length, 0);
});

test("an offer does not spend the charging slot, so cards can still run; a taken slot is not offered", async () => {
  const shared = session();
  const asked = await call(shared.session, "generate_practice", { questionIds: ["q1"] });
  assert.equal(asked.forModel.needs_confirmation, true);
  const cards = await call(shared.session, "generate_cards", { questionIds: ["q1"] });
  assert.equal(cards.forModel.ok, true);
  assert.equal(shared.made.cards.length, 1);
  assert.equal(shared.budget.taken(), 1);

  const spent = session();
  await call(spent.session, "generate_cards", { questionIds: ["q1"] });
  const late = await call(spent.session, "generate_practice", { questionIds: ["q1"] });
  assert.equal(late.forModel.rejected, "limit_reached");
  assert.equal(spent.offers.taken(), 0);
});

test("missing text, a locked feature and a timeout become refusals and do not throw", async () => {
  const empty = session({ records: reader([{ local_id: "q1", subject: "math", payload: { problem: "   ", images: ["data:image/png;base64,bbbb"] } }]) });
  const noText = await call(empty.session, "generate_cards", { questionIds: ["q1"] });
  assert.equal(noText.forModel.rejected, "not_enough_records");
  assert.equal(empty.made.cards.length, 0);
  assert.equal(empty.budget.taken(), 0);

  const absent = session({ records: reader([]) });
  assert.equal((await call(absent.session, "generate_cards", { questionIds: ["q1"] })).forModel.rejected, "not_found");
  const noOffer = await call(absent.session, "generate_practice", { questionIds: ["q1"] });
  assert.equal(noOffer.forModel.rejected, "not_found");
  assert.equal(absent.offers.taken(), 0);

  const locked = session({
    submitCard: async () => ({ statusCode: 403, data: { reason: "feature_locked" } }),
  });
  assert.equal((await call(locked.session, "generate_cards", { questionIds: ["q1"] })).forModel.rejected, "feature_locked");
  const quota = session({
    submitCard: async () => ({ statusCode: 403, data: { reason: "quota_exhausted" } }),
  });
  assert.equal((await call(quota.session, "generate_cards", { questionIds: ["q1"] })).forModel.rejected, "quota_exhausted");

  const hung = session({ submitCard: () => new Promise(() => {}), timeoutMs: 30 });
  const started = Date.now();
  const timed = await call(hung.session, "generate_cards", { questionIds: ["q1"] });
  assert.equal(timed.forModel.rejected, "unavailable");
  assert.ok(Date.now() - started < 2000);
  assert.equal(hung.budget.taken(), 1, "the slot stays taken so a retry in this answer cannot queue a second job");
});

test("rules mention cards, practice and the shelf only when those tools are registered", async () => {
  assert.match(TEACHER_TOOL_RULES, /generate_cards/);
  assert.match(TEACHER_TOOL_RULES, /shelf_list/);
  assert.doesNotMatch(TEACHER_TOOL_RULES, /[㐀-鿿]/);
  assert.match(generateToolRules({ confirm: true }), /needs_confirmation/);
  assert.doesNotMatch(generateToolRules({ confirm: false }), /needs_confirmation|Start/);
  assert.match(teacherToolRules({ confirm: true }), /insight_weak_knowledge/);

  const made = jobs();
  const paid = await buildTeacherTools(buildInput({
    jobs: made,
    shelf: { learning: { call: async () => ({}) }, loadExcerpt: async () => null, verifyNotebook: async () => true },
  }));
  assert.ok(names(paid.session!).includes("generate_cards"));
  assert.ok(names(paid.session!).includes("generate_practice"));
  assert.ok(names(paid.session!).includes("shelf_list"));
  assert.match(paid.rules, /generate_cards/);
  assert.match(paid.rules, new RegExp(SHELF_TOOL_RULES.slice(0, 24)));

  const free = await buildTeacherTools(buildInput({ features: {}, jobs: made }));
  assert.deepEqual(names(free.session!), ["present_choices"]);
  assert.doesNotMatch(free.rules, /generate_|shelf_|notebook_set_mode/);
});

test("the card and practice job APIs receive action submit and store text without images", async () => {
  const inserts: Array<Record<string, unknown>> = [];
  const client = {
    from() {
      let op = "read";
      let payload: Record<string, unknown> | null = null;
      const result = () => {
        if (op === "insert" && payload) {
          inserts.push(payload);
          return { data: { ...payload, status: "succeeded", created_at: "2026-10-24T08:00:00.000Z" }, error: null };
        }
        return { data: null, error: null };
      };
      const builder: object = new Proxy({}, {
        get(_target, prop) {
          if (prop === "then") {
            return (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject);
          }
          if (prop === "maybeSingle") return async () => result();
          if (prop === "insert") return (body: Record<string, unknown>) => { op = "insert"; payload = body; return builder; };
          return () => builder;
        },
      });
      return builder;
    },
    rpc: async () => ({ data: null, error: null }),
  };
  const submitters = createGenerationJobSubmitters({
    env: { STUDY_JOBS: { send: async () => {} }, DEEPSEEK_API_KEY: "offline" } as unknown as CloudflareEnv,
    client: client as unknown as SupabaseClient,
    user: { id: USER },
    locale: "en",
    getMode: (async () => PRODUCT_MODES.allFree) as never,
    now: () => NOW.getTime(),
  });
  const cardId = "11111111-1111-4111-8111-111111111111";
  const practiceId = "22222222-2222-4222-8222-222222222222";
  const card = await submitters.submitCard({
    action: "submit", id: cardId, subject: CARD_SUBJECTS[0], chapter: "Algebra", count: 1,
    sources: [{ id: "q1", problem: "Find x", chapter: "Algebra", images: [] }],
  });
  const practice = await submitters.submitPractice({
    action: "submit", id: practiceId, subject: CARD_SUBJECTS[0], count: 1, difficultyStrategy: "similar",
    sources: [{ id: "q1", problem: "Find x", chapter: "Algebra", category: "signs", images: [] }],
  });
  assert.equal(card.statusCode, 202);
  assert.equal(practice.statusCode, 202);
  assert.equal(inserts.length, 2);
  const stored = JSON.stringify(inserts);
  assert.equal(stored.includes("base64"), false);
  assert.equal(stored.includes("\"images\""), false);
  assert.match(stored, /Find x/);
  assert.equal((card.data.job as { id: string }).id, cardId);
  assert.equal((practice.data.job as { id: string }).id, practiceId);
});

const BOOK = {
  id: "nb1", name: "Algebra", cover: "blue",
  sections: [{ id: "s1", name: "Quadratic", sortOrder: 0 }],
  sortOrder: 0, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-02T00:00:00.000Z",
};

function notebookClient(book: Record<string, unknown> | null) {
  return {
    from(table: string) {
      const data = table === "study_records" && book ? { payload: book, deleted_at: null } : null;
      const body = { data, error: null };
      const builder: object = new Proxy({}, {
        get(_target, prop) {
          if (prop === "then") return (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(body).then(resolve, reject);
          if (prop === "maybeSingle") return async () => body;
          return () => builder;
        },
      });
      return builder;
    },
  };
}

test("a shelf excerpt comes from the notebook loader; a disabled flag refuses; a missing notebook is not owned", async () => {
  const shelf = createTeacherShelf({
    env: { NOTEBOOK_STUDY_ENABLED: "true" },
    client: notebookClient(BOOK) as unknown as SupabaseClient,
    userId: USER,
    records: reader([{ local_id: "m1", payload: { problem: "Find x", notebookId: "nb1", sectionId: "s1", status: "active" } }]),
    locale: "en", timeZone: ZONE, now: NOW, allFree: true,
  });
  const excerpt = await shelf.loadExcerpt("nb1", "s1");
  assert.match(excerpt?.text ?? "", /Find x/);
  assert.equal(excerpt?.title, "Algebra");
  assert.equal(await shelf.verifyNotebook("nb1"), true);
  assert.equal(await shelf.verifyNotebook("missing"), false);

  const off = createTeacherShelf({
    env: {},
    client: notebookClient(BOOK) as unknown as SupabaseClient,
    userId: USER, records: reader([]), locale: "en", timeZone: ZONE, now: NOW, allFree: true,
  });
  await assert.rejects(() => off.loadExcerpt("nb1"), (error: { reason?: string; statusCode?: number }) => {
    assert.equal(error.reason, "not_available");
    assert.equal(error.statusCode, 403);
    return true;
  });
});

test("the loader registers generate tools with the job queue and shelf tools only when the notebook flag allows", async () => {
  const plan = { getPlan: async () => ({ profile: null, exams: [], tasks: [] }) } as never;
  const input = (extra: Partial<StudentPlanLoaderInput> = {}): StudentPlanLoaderInput => ({
    client: {} as never, user: { id: USER }, teacherTurn: true, classmateTurn: false, memoryToolsAllowed: true,
    generate: true, reference: true, mode: "chat", phase: "default", timeZone: ZONE, now: NOW, soloTeacher: true, locale: "en", ...extra,
  });
  const create = (env: Record<string, unknown>, features: Record<string, boolean>, mode = "subscriptions") => createStudentPlanLoader({
    env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: SECRET, ...env } as never,
    store: plan,
    loadFeatures: async () => features,
    getMode: (async () => mode) as never,
    learningStore: () => reader(),
    learningService: () => ({ call: async () => ({}) }),
    log: () => {},
  });
  const queue = { STUDY_JOBS: { send: async () => {} } };
  const withJobs = (await create(queue, PAID)(input()))!;
  assert.ok(names(withJobs.teacherTools!).includes("generate_cards"));
  assert.ok(names(withJobs.teacherTools!).includes("generate_practice"));
  assert.equal(names(withJobs.teacherTools!).some((name) => name.startsWith("shelf_")), false);

  const noQueue = (await create({}, PAID)(input()))!;
  assert.equal((noQueue.teacherTools ? names(noQueue.teacherTools) : []).includes("generate_cards"), false);

  const flagged = (await create({ NOTEBOOK_STUDY_ENABLED: "true" }, {}, PRODUCT_MODES.allFree)(input()))!;
  assert.ok(names(flagged.teacherTools!).includes("shelf_list"));
  assert.ok(names(flagged.teacherTools!).includes("notebook_set_mode"));

  const dark = (await create({}, {}, PRODUCT_MODES.allFree)(input()))!;
  assert.equal(names(dark.teacherTools!).some((name) => name.startsWith("shelf_")), false);
  const unpaid = (await create({ NOTEBOOK_STUDY_ENABLED: "true" }, { aiCardGeneration: false })(input()))!;
  assert.equal((unpaid.teacherTools ? names(unpaid.teacherTools) : []).some((name) => name.startsWith("shelf_")), false);
});

async function drive(search: { definitions: readonly { function: { name: string } }[]; execute: (call: { id: string; name: string; arguments: string }) => Promise<unknown> }, toolName: string, args: unknown, consent?: TeacherConsentRun) {
  const events: NormalizedStreamDelta[] = [];
  let pass = 0;
  const seen: string[][] = [];
  const stream = async function* (_messages: unknown[], system: string, options: Record<string, unknown>): AsyncGenerator<ProviderDelta> {
    pass += 1;
    seen.push(((options.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((tool) => tool.function.name));
    if (pass === 1 && !consent) {
      yield { toolCalls: [{ index: 0, id: "c1", function: { name: toolName, arguments: JSON.stringify(args) } }], finishReason: "tool_calls" };
      return;
    }
    if (consent) assert.match(system, /Agreed action result/);
    yield { text: "Ready when you are.", finishReason: "stop" };
  };
  for await (const event of streamWithStudyTools({
    stream, messages: [{ role: "user", content: "Make cards" }], system: "Teach.", options: {}, search: search as never,
    ...(consent ? { teacherConsent: consent } : {}), log: () => {},
  })) events.push(event);
  return { events, seen };
}

test("status lines for cards and the shelf are emitted once, from the study stream", async () => {
  const made = jobs();
  const paid = await buildTeacherTools(buildInput({
    features: PAID, jobs: made,
    shelf: { learning: { call: async () => ({ notebooks: [] }) }, loadExcerpt: async () => ({ text: "Find x", title: "Algebra" }), verifyNotebook: async () => true },
  }));
  const cards = await drive(paid.session!, "generate_cards", { questionIds: ["q1"] });
  assert.deepEqual(cards.events.filter((event) => event.teacherTool).map((event) => event.teacherTool), [
    { status: "running", kind: "cards" }, { status: "done", kind: "cards" },
  ]);
  assert.equal(made.cards.length, 1);
  assert.deepEqual(cards.events.find((event) => event.followUp)?.followUp, { items: [{ kind: "open_cards" }] });

  const shelf = await drive(paid.session!, "shelf_list", {});
  assert.deepEqual(shelf.events.filter((event) => event.teacherTool).map((event) => event.teacherTool), [
    { status: "running", kind: "shelf" }, { status: "done", kind: "shelf" },
  ]);
});

test("Start on practice runs once before the model and the tool is not offered again", async () => {
  const made = jobs();
  const asked = await call(session({ ...jobsSpread(made) }).session, "generate_practice", { questionIds: ["q1"] });
  const token = (asked.metadata as { offer: { token: string } }).offer.token;
  const wired = jobs();
  const turn = await buildTeacherTools(buildInput({ jobs: wired, records: reader(), consentToken: token }));
  const driven = await drive(turn.session!, "generate_practice", { questionIds: ["q1"] }, turn.consent);
  assert.equal(wired.practice.length, 1);
  assert.equal(driven.seen[0].includes("generate_practice"), false);
  assert.deepEqual(driven.events.filter((event) => event.teacherTool).map((event) => event.teacherTool), [
    { status: "running", kind: "practice" }, { status: "done", kind: "practice" },
  ]);
  assert.deepEqual(driven.events.find((event) => event.followUp)?.followUp, { items: [{ kind: "open_practice" }] });
});

function jobsSpread(made: ReturnType<typeof jobs>): Partial<GenerateToolsInput> {
  return { submitCard: made.submitCard, submitPractice: made.submitPractice, records: reader() };
}

function buildInput(over: Partial<BuildTeacherToolsInput> = {}): BuildTeacherToolsInput {
  return {
    client: {} as never, userId: USER, features: PAID, allFree: false, records: reader(), offerSecret: SECRET,
    now: NOW, timeZone: ZONE, locale: "en", generate: (async () => { throw new Error("no model"); }) as never, ...over,
  };
}
