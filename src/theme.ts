// StudyWAM 日夜主题的时间逻辑
import { useEffect, useState, useSyncExternalStore } from "react";
import { getAppearance, subscribeAppearance } from "./appearance/appearance.ts";
import { beginThemeTransition } from "./ui/motion.ts";

export type ThemeName = "day" | "night";

export const NIGHT_START_HOUR = 19; // 含
export const NIGHT_END_HOUR = 6; // 不含

/** 按本机时间判断：19:00 – 次日 06:00 为夜间。不发任何请求。 */
export function themeForDate(date = new Date()): ThemeName {
  const h = date.getHours();
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR ? "night" : "day";
}

/**
 * 首屏就已经是对的那一套（初始值直接算，不会先亮一下再切）。
 * 每分钟核对一次；页面从后台切回来时立刻核对一次。
 */
export function useTimeTheme(): ThemeName {
  const [theme, setTheme] = useState(themeForDate);

  useEffect(() => {
    let current = theme;
    let finishTransition = () => {};
    const sync = () => {
      const next = themeForDate();
      if (next === current) return;
      current = next;
      finishTransition();
      finishTransition = beginThemeTransition(document.documentElement);
      setTheme(next);
    };
    const id = setInterval(sync, 60_000);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      finishTransition();
    };
  }, []);

  return theme;
}

/**
 * 应用主题：设置里选了「日间 / 夜间」就用选定值，「自动」按本机时间。
 * 手动切换的颜色过渡由 updateAppearance 在状态变化前开始，与按时间切换一致。
 */
export function useAppTheme(): ThemeName {
  const timeTheme = useTimeTheme();
  const { theme: preference } = useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
  return preference === "auto" ? timeTheme : preference;
}

// ── 图表配色：recharts 读不到 CSS 变量，按主题取值 ──────────────
//
// V2 规则（docs/studywam-v2/DESIGN_SYSTEM.md §3 / PRODUCT_CONTRACT.md §K.2）：
// 柱只用墨色阶，最多一根朱色柱（落在第一分类，即当前最突出的那类）；
// 青只用于"学生赢得的"结果。这里不再使用旧的橙/蓝/绿分类色。
export type ChartColors = {
  cat: string[];
  chapter: string[];
  grid: string;
  tick: string;
  tickSize: number;
  tooltipBg: string;
  tooltipInk: string;
  qing: string;
};

const CHART: Record<ThemeName, ChartColors> = {
  day: {
    // 第一项是唯一的朱色高亮，其余为墨色阶
    cat: ["#B3402A", "#2B2620", "#4F483F", "#6B6358", "#8A8F8C", "#B3B7B4"],
    chapter: ["#B3402A", "#2B2620", "#4F483F", "#6B6358", "#8A8F8C", "#B3B7B4", "#C6C9C6", "#D5D8D5"],
    grid: "rgba(20,24,26,0.14)",
    tick: "#6B6358",
    tickSize: 13,
    tooltipBg: "#FBF9F3",
    tooltipInk: "#2B2620",
    qing: "#17695D",
  },
  night: {
    cat: ["#EE8069", "#ECE4D6", "#C9BEAE", "#B3ADA4", "#6E7674", "#565D5C"],
    chapter: ["#EE8069", "#ECE4D6", "#C9BEAE", "#B3ADA4", "#6E7674", "#565D5C", "#454B4A", "#383E3D"],
    grid: "rgba(233,235,231,0.12)",
    tick: "#B3ADA4",
    tickSize: 13,
    tooltipBg: "#2B2723",
    tooltipInk: "#ECE4D6",
    qing: "#5CC3AE",
  },
};

/** 在 App 里：const chart = chartColors(theme); 然后用 chart.cat / chart.grid … */
export function chartColors(theme: ThemeName): ChartColors {
  return CHART[theme] || CHART.day;
}
