import { useEffect, useRef, useState } from "react";
import {
  INITIAL_STATUS_PHRASE,
  isImmediateStatusPhase,
  nextShortWord,
  pickStatusVariant,
  prefersReducedMotion,
  SHORT_WORD_INTERVAL_MS,
  statusPhraseFor,
  statusPhrasesFor,
  usesShortWords,
} from "./statusPhrases.ts";

/**
 * 等待中按请求阶段显示的状态文案。
 *
 * phase 由调用方根据真实可观测的请求进度传入；组件本身不按时钟轮换，
 * 避免文案与实际请求阶段脱节。首句延迟结束后，phase 变化才会带来新的状态词。
 *
 * srLabel：调用处如果本身在 aria-live 区域里，朗读固定说明，阶段文案对读屏隐藏。
 *
 * lead + startAfterMs：可以先显示 lead，超过延迟后再显示阶段文案。
 *
 * liveText：老师自己说的一句话（服务端推理摘要，P6）。有就直接显示，替换上一句，淡入不跳动。
 * 没有时：只说确定的事（读图、查资料、翻记忆、用工具、画图）；其余时间用短词轮换
 * （每 3–4 秒换一个、不连续重复；减少动效偏好时不轮换）。
 */
export default function StatusPhrase({
  pool = "solve",
  phase = "reasoning",
  srLabel = "",
  lead = "",
  startAfterMs = 0,
  skipDelayWhenReducedMotion = true,
  liveText = "",
}: {
  pool?: string;
  phase?: string;
  srLabel?: string;
  lead?: string;
  startAfterMs?: number;
  skipDelayWhenReducedMotion?: boolean;
  liveText?: string;
}) {
  // 同一请求里固定一个同义说法编号；真正的文案变化由请求阶段变化驱动。
  const variantRef = useRef<number | null>(null);
  if (variantRef.current === null) variantRef.current = pickStatusVariant();

  const [started, setStarted] = useState(
    // 延迟首屏使用固定的 lead，避免 SSR 与客户端初始输出不一致。
    () => startAfterMs <= 0,
  );

  useEffect(() => {
    if (startAfterMs <= 0 || (skipDelayWhenReducedMotion && prefersReducedMotion())) {
      setStarted(true);
      return undefined;
    }

    setStarted(false);
    const delay = window.setTimeout(() => setStarted(true), startAfterMs);
    return () => window.clearTimeout(delay);
  }, [skipDelayWhenReducedMotion, startAfterMs]);

  // 短词轮换：每次等待从随机一个开始，之后每隔几秒换成另一个。
  const rotating = !liveText && usesShortWords(pool, phase);
  const words = rotating ? statusPhrasesFor(pool, phase) : [];
  const [word, setWord] = useState(() => (words.length ? words[variantRef.current! % words.length] : ""));
  const wordsKey = words.join("|");
  useEffect(() => {
    if (!rotating || prefersReducedMotion()) return undefined;
    const timer = window.setInterval(() => setWord(current => nextShortWord(words, current)), SHORT_WORD_INTERVAL_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rotating, wordsKey]);

  const phrase = liveText
    ? liveText
    : started || isImmediateStatusPhase(phase)
    ? (rotating ? (words.includes(word) ? word : words[0]) : statusPhraseFor(pool, phase, variantRef.current))
    : lead || INITIAL_STATUS_PHRASE;

  return (
    <>
      {srLabel ? <span className="msc-visually-hidden">{srLabel}</span> : null}
      {/* 单行占位：轮换短词时不换行、不用 key 重挂载，避免等待行上下跳。 */}
      <span
        style={{ display: "inline-block", minHeight: "1.35em", whiteSpace: "nowrap", verticalAlign: "text-bottom" }}
        aria-hidden={srLabel ? "true" : undefined}
      >
        <span className="msc-status-phrase">{phrase}</span>
      </span>
    </>
  );
}
