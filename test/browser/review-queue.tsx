import { useMemo, useRef } from "react";
import { createRoot } from "react-dom/client";
import ReviewQueuePage from "../../src/review/ReviewQueuePage.tsx";
import useReviewQueueController from "../../src/review/useReviewQueueController.ts";
import { buildReviewQueue, type ReviewItemView } from "../../src/review/reviewQueue.ts";

const now = new Date("2026-09-13T12:00:00Z");
const wrongEntries = Array.from({ length: 10 }, (_, index) => ({
  id: `wrong-${String(index).padStart(2, "0")}`,
  problem: `错题 ${index}：$x^2+${index}=0$`,
  subject: "math",
  nextReview: "2026-09-13",
  status: "active",
  reviewCount: index,
  interval: 1,
  createdAt: `2026-09-01T00:00:${String(index).padStart(2, "0")}Z`,
}));
const flashcards = Array.from({ length: 40 }, (_, index) => ({
  id: `card-${String(index).padStart(3, "0")}`,
  front: `卡片 ${index}：$a^2+b^2=c^2$`,
  back: `答案 ${index}`,
  subject: "物理",
  chapter: "基础",
  nextReview: "2026-09-13",
  status: "active",
  reviewCount: index,
  interval: 1,
  createdAt: `2026-09-02T00:00:${String(index).padStart(2, "0")}Z`,
}));

export function ReviewHarness() {
  const attemptsRef = useRef(0);
  const model = useMemo(() => buildReviewQueue({
    now,
    timeZone: "Asia/Taipei",
    subjectLabels: { math: "数学" },
    wrongEntries,
    flashcards,
    // 错题这一整类被锁定，不能进入开始数量；卡片仍可执行。
    canReviewWrongBook: false,
    canReviewCards: true,
  }), []);
  const controller = useReviewQueueController({
    ownerId: "browser-review-account",
    availableItems: model.items,
    startItems: model.executableDueItems,
    onScore: async (item) => {
      attemptsRef.current += 1;
      // 第一项故意模拟一次可恢复的本地保存失败，第二次才允许推进。
      if (item.id === "card-000" && attemptsRef.current === 1) return false;
      (window as unknown as { __reviewScoreCount?: number }).__reviewScoreCount =
        ((window as unknown as { __reviewScoreCount?: number }).__reviewScoreCount || 0) + 1;
      return true;
    },
  });
  const startWrong = (item: ReviewItemView) => {
    (window as unknown as { __reviewWrongStart?: string }).__reviewWrongStart = item.id;
    controller.markCurrentScored(item);
  };
  const cardsById = Object.fromEntries(flashcards.map((card) => [card.id, card]));
  return (
    <ReviewQueuePage
      model={model}
      controller={controller}
      cardsById={cardsById}
      onStartWrongReview={startWrong}
      onDeleteItem={() => true}
      onOpenWrongBook={() => {}}
      onOpenCards={() => {}}
      onOpenSubscription={() => {}}
    />
  );
}

if (location.pathname.endsWith("/review-queue.html")) {
const root = document.querySelector(".msc-app");
root?.setAttribute("data-theme", new URLSearchParams(location.search).get("theme") || "day");
const mount = document.querySelector("#mount");
if (!mount) throw new Error("缺少统一复习验收挂载点");
createRoot(mount).render(<ReviewHarness />);

}
