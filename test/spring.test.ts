import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SPRING_PRESETS, springEasing, springPosition, type SpringName } from '../src/motion/spring.ts';

const css = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8');
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const names = Object.keys(SPRING_PRESETS) as SpringName[];
const expected: Record<SpringName, { dur: [number, number]; overshoot: [number, number] }> = {
  soft: { dur: [500, 560], overshoot: [0.04, 0.06] },
  settle: { dur: [330, 390], overshoot: [0.01, 0.03] },
  pop: { dur: [480, 550], overshoot: [0.1, 0.14] },
};

test('spring: 三组参数的曲线终点为 1，时长与过冲在预期范围', () => {
  for (const name of names) {
    const { stiffness, damping } = SPRING_PRESETS[name];
    const s = springEasing(stiffness, damping);
    assert.ok(s.durationMs >= expected[name].dur[0] && s.durationMs <= expected[name].dur[1], `${name} 时长 ${s.durationMs}`);
    assert.ok(s.overshoot >= expected[name].overshoot[0] && s.overshoot <= expected[name].overshoot[1], `${name} 过冲 ${s.overshoot}`);
    const points = s.easing.replace(/^linear\(|\)$/g, '').split(', ').map(Number);
    assert.equal(points.length, 25);
    assert.equal(points[0], 0);
    assert.equal(points.at(-1), 1);
    for (const p of points) assert.ok(Number.isFinite(p));
    // 稳定时刻之后一直在阈值内
    for (let ms = s.durationMs + 1; ms <= 3000; ms += 7) {
      assert.ok(Math.abs(1 - springPosition(stiffness, damping, ms / 1000)) < 0.005, `${name}@${ms}`);
    }
  }
  // 临界 / 过阻尼分支同样收敛到 1
  assert.ok(Math.abs(1 - springPosition(100, 20, 3)) < 1e-6);
  assert.ok(springEasing(100, 20).overshoot < 1e-9);
});

test('spring: theme.css 里写死的 linear(…) 与时长和生成函数完全一致', () => {
  const supports = css.match(/@supports \(animation-timing-function: linear\(0, 1\)\) \{\s*:root \{([\s\S]*?)\n  \}\n\}/);
  assert.ok(supports, '缺少 @supports linear() 覆盖块');
  for (const name of names) {
    const { stiffness, damping } = SPRING_PRESETS[name];
    const s = springEasing(stiffness, damping);
    assert.ok(supports[1].includes(`--spring-${name}: ${s.easing};`), `--spring-${name} 与生成结果不一致，请运行 scripts/print-springs.ts`);
    assert.ok(supports[1].includes(`--spring-${name}-dur: ${s.durationMs}ms;`), `--spring-${name}-dur 与生成结果不一致`);
  }
});

test('spring: 回落值与减少动态效果', () => {
  assert.match(css, /--spring-soft: var\(--ease-out\);\s*--spring-soft-dur: var\(--dur-slow\);/);
  assert.match(css, /--spring-settle: var\(--ease-out\);\s*--spring-settle-dur: var\(--dur\);/);
  assert.match(css, /--spring-pop: var\(--ease-soft\);\s*--spring-pop-dur: var\(--dur\);/);
  const reduced = '--spring-soft-dur: 1ms; --spring-settle-dur: 1ms; --spring-pop-dur: 1ms;';
  assert.match(css, new RegExp(`@media \\(prefers-reduced-motion: reduce\\)[\\s\\S]*?${reduced}`));
  assert.match(css, new RegExp(`:root\\[data-motion="reduce"\\] \\{[^}]*${reduced}`));
  // 回落块在 @supports 之前，覆盖块在减少动态效果规则之前
  assert.ok(css.indexOf('--spring-soft: var(--ease-out)') < css.indexOf('@supports (animation-timing-function: linear(0, 1))'));
  assert.ok(css.indexOf('@supports (animation-timing-function: linear(0, 1))') < css.indexOf('@media (prefers-reduced-motion: reduce)'));
});

test('spring: 进场只动 transform / opacity，不挡点击，接线到位', () => {
  assert.match(css, /@keyframes msc-spring-student-in \{ from \{ opacity: 0; transform: translateY\(6px\) scale\(\.99\); \} to \{ opacity: 1; transform: none; \} \}/);
  const springKeyframes = [...css.matchAll(/@keyframes (msc-spring-[\w-]+) \{([^\n]*)\}/g)];
  assert.ok(springKeyframes.length >= 5);
  for (const [, name, body] of springKeyframes) {
    assert.doesNotMatch(body.replace(/opacity|transform/g, ''), /\b(width|height|top|left|margin|padding)\b/, name);
  }
  for (const file of ['theme.css', 'app/navDrawer.css', 'ui/actionMenu.css', 'teammates/teammatesPage.css', 'sideChat/sideChat.css']) {
    assert.doesNotMatch(read(file), /pointer-events:\s*none[^;]*spring/, file);
  }
  assert.match(css, /\.msc-student-enter \{ animation: msc-spring-student-in var\(--spring-soft-dur\) var\(--spring-soft\)/);
  assert.match(css, /\.msc-answer-enter \{ animation: msc-spring-answer-in var\(--spring-soft-dur\) var\(--spring-soft\)/);
  assert.match(css, /msc-spring-sheet-in var\(--spring-settle-dur\) var\(--spring-settle\)/);
  assert.match(css, /\.msc-jump-to-latest\[data-presence="enter"\] \{ animation: msc-spring-pop-in var\(--spring-pop-dur\) var\(--spring-pop\)/);
  assert.match(read('app/navDrawer.css'), /animation: msc-nav-enter var\(--spring-soft-dur\) var\(--spring-soft\)/);
  assert.match(read('app/navDrawer.css'), /msc-nav-exit var\(--spring-soft-dur\) var\(--spring-soft\)/);
  assert.match(read('ui/actionMenu.css'), /msc-sheet-rise var\(--spring-settle-dur\) var\(--spring-settle\)/);
  assert.match(read('sideChat/sideChat.css'), /\.msc-side-chat-entry\.is-open \{[^}]*animation: msc-sheet-rise var\(--spring-settle-dur\) var\(--spring-settle\)/);
  const mates = read('teammates/teammatesPage.css');
  assert.match(mates, /@media \(max-width: 767px\) \{[\s\S]*data-view="pane"\] \.msc-mates-pane \{ animation: msc-mates-slide-from-right var\(--spring-soft-dur\) var\(--spring-soft\)/);
  assert.match(mates, /translateX\(18px\)/);
  assert.match(mates, /translateX\(-18px\)/);
  assert.match(read('msc-theme.css'), /\.msc-btn:not\(:disabled\):active \{\s*transform: scale\(var\(--press-scale\)\);/);
});
