import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse, type Node } from "postcss";

const mscCss = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const themeCss = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

function ruleBody(source: string, selector: string): string {
  const ast = parse(source);
  let body = "";
  ast.walkRules(rule => {
    if (!body && rule.selector === selector) body = rule.toString();
  });
  assert.notEqual(body, "", `缺少 ${selector} 规则`);
  return body;
}

test("主按钮按下有更清楚的缩放和内描边，且保留普通按钮的快速按下与弹簧回弹", () => {
  const primary = ruleBody(mscCss, ".msc-btn-primary:not(:disabled):active");
  assert.match(primary, /transform:\s*scale\(var\(--press-scale-strong\)\)\s*;/);
  // 独立内描边不能再占用焦点 outline；保留按压与焦点两个信号。
  const ring = ruleBody(mscCss, ".msc-btn-primary:not(:disabled):active::before");
  assert.match(ring, /position:\s*absolute/);
  assert.match(ring, /inset:\s*0\s*;/);
  assert.match(ring, /border:\s*2px solid var\(--action-ink\)\s*;/);
  assert.match(ring, /border-radius:\s*var\(--radius-hand\)/);
  assert.match(ring, /pointer-events:\s*none/);
  assert.doesNotMatch(primary, /outline:/);

  const active = ruleBody(mscCss, ".msc-btn:not(:disabled):active");
  assert.match(active, /transform:\s*scale\(var\(--press-scale\)\)\s*;/);
  assert.match(active, /transition:[\s\S]*transform var\(--dur-fast\) var\(--ease-out\)/);

  const button = ruleBody(mscCss, ".msc-btn");
  assert.match(button, /transform var\(--spring-pop-dur\) var\(--spring-pop\)/);
  assert.match(primary, /:not\(:disabled\):active/);
});

test("两种 reduced-motion 规则仍即时禁用按下位移和过渡，同时不清除主按钮内描边", () => {
  assert.match(
    themeCss,
    /:root\[data-motion="reduce"\][\s\S]*?\.msc-btn:not\(:disabled\):active[\s\S]*?transform:\s*none\s*!important;/,
  );
  assert.match(
    themeCss,
    /:root\[data-motion="reduce"\] \*, :root\[data-motion="reduce"\] \*::before, :root\[data-motion="reduce"\] \*::after \{[\s\S]*?transition:\s*none\s*!important;/,
  );
  assert.match(
    themeCss,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.msc-btn:not\(:disabled\):active[\s\S]*?transform:\s*none\s*!important;/,
  );
  assert.match(
    themeCss,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\*, \*::before, \*::after \{[\s\S]*?transition:\s*none\s*!important;/,
  );

  const reducedRuleBodies: string[] = [];
  parse(themeCss).walkRules(rule => {
    if (rule.selector.includes(':root[data-motion="reduce"]')) reducedRuleBodies.push(rule.toString());
    let parent: Node | undefined = rule.parent;
    while (parent) {
      if (parent.type === 'atrule' && 'name' in parent && parent.name === 'media' && 'params' in parent && parent.params === '(prefers-reduced-motion: reduce)') {
        reducedRuleBodies.push(rule.toString());
        break;
      }
      parent = parent.parent;
    }
  });
  assert.ok(reducedRuleBodies.length > 0);
  for (const body of reducedRuleBodies) assert.doesNotMatch(body, /box-shadow:\s*none/);
});
