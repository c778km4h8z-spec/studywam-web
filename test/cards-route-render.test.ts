import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { renderRouteAtPath } from "./support-route-render.ts";

let vite: Awaited<ReturnType<typeof createServer>> | undefined;

test.after(async () => {
  await vite?.close();
});

test.before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
}, { timeout: 300_000 });

function getVite() {
  assert.ok(vite, "Vite SSR fixture initialized");
  return vite;
}

type Card = Record<string, unknown> & { id: string };

function card(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    subject: "物理",
    chapter: "力学",
    front: `正面 ${id}`,
    back: `背面 ${id}`,
    dateAdded: "2026-09-01",
    nextReview: "2026-09-02",
    interval: 3,
    reviewCount: 1,
    status: "active",
    ...overrides,
  };
}

const dueCard = card("due-1");
const upcomingCard = card("upcoming-1", { nextReview: "2026-09-03" });
const masteredCard = card("mastered-1", { status: "mastered" });

function cardsRouteProps(overrides: Record<string, unknown> = {}) {
  const noop = () => {};
  return {
    selectedSourceEntries: [
      { id: "entry-1", problem: "题目 entry-1", chapter: "函数", subject: "math" },
    ],
    allFree: false,
    paid: true,
    onUsageChange: noop,
    dueCardCount: 1,
    subjectLabel: "物理",
    subjectViewAll: false,
    showAddCard: false,
    setShowAddCard: noop,
    cardSubject: "物理",
    setCardSubject: noop,
    FLASHCARD_SUBJECTS: ["物理", "化学", "生物"],
    cardChapter: "",
    setCardChapter: noop,
    cardFront: "",
    setCardFront: noop,
    cardBack: "",
    setCardBack: noop,
    addFlashcard: noop,
    dueCards: [dueCard],
    upcomingCards: [upcomingCard],
    revealedIds: [],
    toggleReveal: noop,
    updateCardReview: noop,
    deleteFlashcard: noop,
    daysUntil: () => 3,
    formatShort: (value: string) => String(value),
    masteredCards: [masteredCard],
    actions: {
      chooseCardSources: noop,
      useSelectedCardSources: noop,
      saveGeneratedCards: () => true,
    },
    ...overrides,
  };
}

function notebookRuntime(cardOverrides: Record<string, unknown> = {}) {
  const noop = () => {};
  const cardsProps = cardsRouteProps(cardOverrides);
  const allCards = [
    ...(cardsProps.dueCards as Card[]),
    ...(cardsProps.upcomingCards as Card[]),
    ...(cardsProps.masteredCards as Card[]),
  ];
  return {
    notebooks: [{ id: "nb-physics", name: "物理", cover: "grid", sections: [], sortOrder: 0, createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z" }],
    entries: [],
    cards: allCards.map((item) => ({ ...item, notebookId: "nb-physics" })),
    daysUntil: (value: unknown) => String(value).includes("09-02") ? 0 : 3,
    wrongBookProps: { actions: {} },
    cardsProps,
    canUseWrongBook: true,
    canUseCards: true,
    actions: { create: noop, rename: noop, changeCover: noop, reorder: noop, addSection: noop, renameSection: noop, reorderSections: noop, removeSection: noop, move: noop, deleteEmpty: noop, deleteAndMove: noop, deleteWithContents: noop },
    onOpenReview: noop,
  };
}

test("/notebooks/:id?tab=cards 由 Router 挂载书本卡片页，列表和生成入口都真实渲染", async () => {
  const rendered = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", { notebooks: notebookRuntime() });

  assert.match(rendered, /从错题生成卡片/);
  assert.match(rendered, /待复习 1 张/);
  assert.match(rendered, /未到复习时间 1 张/);
  assert.match(rendered, /已掌握 1 张/);
  assert.match(rendered, /正面 due-1/);
  assert.match(rendered, /正面 upcoming-1/);
  assert.match(rendered, /搜索学习卡片/);
  assert.match(rendered, /\+ 加一张卡片/);
});

test("错题本选的来源带到学习卡片，并显示为这次生成的依据", async () => {
  const rendered = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", { notebooks: notebookRuntime() });

  assert.match(rendered, /已选 1 道错题/);
  assert.match(rendered, /题目 entry-1/);
  // 已经选过来源时，按钮是"重新选择"，而不是第一次的"从书本里选择"。
  assert.match(rendered, /重新选择错题/);
});

test("还没选来源时提示从书本里挑，而不是直接生成", async () => {
  const rendered = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", {
    notebooks: notebookRuntime({ selectedSourceEntries: [] }),
  });

  assert.match(rendered, /已选 0 道错题/);
  assert.match(rendered, /从书本里选择/);
});

test("复习状态由 revealedIds 决定：盖住时只给揭晓，揭晓后才出三档评价", async () => {
  const hidden = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", { notebooks: notebookRuntime() });
  assert.match(hidden, /揭晓答案/);
  assert.doesNotMatch(hidden, /轻松想起来/);
  assert.doesNotMatch(hidden, /背面 due-1/);

  const revealed = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", {
    notebooks: notebookRuntime({ revealedIds: ["due-1"] }),
  });
  assert.match(revealed, /背面 due-1/);
  assert.match(revealed, /轻松想起来/);
  assert.match(revealed, /想了一会儿/);
  assert.match(revealed, /还是不会/);
});

test("手动加卡表单展开时带着学科、章节和正反面输入", async () => {
  const rendered = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", {
    notebooks: notebookRuntime({ showAddCard: true, cardFront: "牛顿第二定律" }),
  });

  assert.match(rendered, /placeholder="章节（自由填写）"/);
  assert.match(rendered, /placeholder="正面：问题\/术语"/);
  assert.match(rendered, /placeholder="背面：答案\/解释"/);
  assert.match(rendered, /牛顿第二定律/);
});

test("没有卡片时给出空状态，而不是空白页", async () => {
  const rendered = await renderRouteAtPath(getVite(), "/notebooks/nb-physics?tab=cards", {
    notebooks: notebookRuntime({
      dueCards: [],
      upcomingCards: [],
      masteredCards: [],
      dueCardCount: 0,
    }),
  });

  assert.match(rendered, /还没有学习卡片/);
});
