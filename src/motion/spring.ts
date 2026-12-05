/**
 * 弹簧缓动生成：按刚度 / 阻尼算位移曲线，输出 CSS `linear(…)` 和稳定时长。
 * 思路参考 DS-Bot（Apache-2.0）的做法，代码为自写。
 * 结果写死在 src/theme.css；`test/spring.test.ts` 用本函数重算并要求完全一致。
 * 改参数：改 SPRING_PRESETS，运行 `node --experimental-strip-types scripts/print-springs.ts`，把输出贴进 theme.css。
 */

export interface SpringEasing {
  durationMs: number;
  easing: string;
  /** 最大超出终点的比例（0.05 = 5%） */
  overshoot: number;
}

export const SPRING_SETTLE_EPSILON = 0.005;
export const SPRING_POINTS = 25;

/** 初值 0、终值 1、初速 0 的弹簧位移，t 单位秒。 */
export function springPosition(stiffness: number, damping: number, t: number): number {
  const w = Math.sqrt(stiffness);
  const zeta = damping / (2 * w);
  if (zeta < 1) {
    const wd = w * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
  }
  return 1 - (1 + w * t) * Math.exp(-w * t);
}

export function springEasing(stiffness: number, damping: number): SpringEasing {
  // 稳定时刻：此后与终点的差一直小于阈值（1ms 步长，0 到 3s，取最后一个不满足的时刻）。
  let settleMs = 0;
  let overshoot = 0;
  for (let ms = 0; ms <= 3000; ms += 1) {
    const x = springPosition(stiffness, damping, ms / 1000);
    if (Math.abs(1 - x) >= SPRING_SETTLE_EPSILON) settleMs = ms;
    if (x - 1 > overshoot) overshoot = x - 1;
  }
  const points: string[] = [];
  for (let i = 0; i < SPRING_POINTS; i += 1) {
    const x =
      i === SPRING_POINTS - 1
        ? 1
        : springPosition(stiffness, damping, ((settleMs * i) / (SPRING_POINTS - 1)) / 1000);
    points.push(String(Number(x.toFixed(4))));
  }
  return { durationMs: settleMs, easing: `linear(${points.join(", ")})`, overshoot };
}

export const SPRING_PRESETS = {
  soft: { stiffness: 170, damping: 18 },
  settle: { stiffness: 400, damping: 31.2 },
  pop: { stiffness: 320, damping: 20 },
} as const;

export type SpringName = keyof typeof SPRING_PRESETS;

/** 可直接贴进 theme.css 的变量声明。 */
export function springCssDeclarations(): string {
  return (Object.keys(SPRING_PRESETS) as SpringName[])
    .map((name) => {
      const { stiffness, damping } = SPRING_PRESETS[name];
      const s = springEasing(stiffness, damping);
      return `--spring-${name}: ${s.easing};\n--spring-${name}-dur: ${s.durationMs}ms;`;
    })
    .join("\n");
}
