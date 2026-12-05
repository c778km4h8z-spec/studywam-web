import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { containsCjk, copyFor, defineCopy, registeredCopies, type CopyShape } from "../shared/i18n.ts";
import { detectLocale, getLocale, intlLocale } from "../src/i18n/locale.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const COPY_DIRS = ["src/copy", "shared/copy"];
const copyFiles = COPY_DIRS.flatMap((dir) =>
  readdirSync(`${root}${dir}`).filter((name) => name.endsWith(".ts")).map((name) => `${dir}/${name}`));

// 加载全部文案模块，让它们登记到 registry。
await Promise.all(copyFiles.map((file) => import(pathToFileURL(`${root}${file}`).href)));

/**
 * 用来调用文案函数的「万能参数」：当数字用是 2，当字符串用是 "x"，
 * 取任何属性、再调用都返回自己，所以对象参数、`.slice()` 等写法都能跑通。
 */
function universalArg(): unknown {
  const target = function () {} as unknown as Record<string | symbol, unknown>;
  const proxy: unknown = new Proxy(target, {
    get(_target, key) {
      if (key === Symbol.toPrimitive) return (hint: string) => (hint === "number" ? 2 : "x");
      if (key === "length") return 2;
      return proxy;
    },
    apply() { return proxy; },
  });
  return proxy;
}

function callSample(fn: (...args: unknown[]) => unknown): unknown {
  return fn(...Array.from({ length: Math.max(fn.length, 5) }, universalArg));
}

type Problem = string;

/** 不要求中英条数一致的词表（只此一处，原因见 src/copy/status.ts 的注释；不得借此放宽其他文案）。 */
const INDEPENDENT_WORD_LISTS = new Set(["status.shortWords"]);

function compare(path: string, zh: unknown, en: unknown, problems: Problem[]) {
  if (typeof zh === "string") {
    if (typeof en !== "string") return problems.push(`${path}: 英文不是字符串`);
    if (!containsCjk(zh)) {
      // 不含中文的值（键名、符号、品牌名）两边必须一致，防止把标识符当文案改掉。
      if (en !== zh) problems.push(`${path}: 中文版不含中文，英文版必须保持一致（"${zh}" ≠ "${en}"）`);
      return;
    }
    if (!en.trim()) problems.push(`${path}: 英文为空`);
    else if (containsCjk(en)) problems.push(`${path}: 英文里还有中文或中文标点："${en}"`);
    return;
  }
  if (typeof zh === "function") {
    if (typeof en !== "function") return problems.push(`${path}: 英文不是函数`);
    let zhOut: unknown;
    let enOut: unknown;
    try { zhOut = callSample(zh as (...args: unknown[]) => unknown); } catch (error) { return problems.push(`${path}: 中文函数用样例参数调用失败：${String(error)}`); }
    try { enOut = callSample(en as (...args: unknown[]) => unknown); } catch (error) { return problems.push(`${path}: 英文函数用样例参数调用失败：${String(error)}`); }
    if (typeof zhOut === "string" && typeof enOut === "string") {
      if (containsCjk(enOut)) problems.push(`${path}(): 英文结果里还有中文："${enOut}"`);
      if (!enOut.trim()) problems.push(`${path}(): 英文结果为空`);
    } else if (typeof zhOut !== typeof enOut) {
      problems.push(`${path}(): 两种语言返回的类型不同`);
    }
    return;
  }
  if (Array.isArray(zh) && INDEPENDENT_WORD_LISTS.has(path)) {
    // 短词表（P6）：中英各自写、不互相翻译，条数可以不同；只检查英文每条非空、不含中文、中文每条含中文。
    if (!Array.isArray(en)) return problems.push(`${path}: 英文不是数组`);
    if (zh.length < 10 || en.length < 10) problems.push(`${path}: 每种语言至少 10 个词`);
    for (const word of en) {
      if (typeof word !== "string" || !word.trim()) problems.push(`${path}: 英文词为空`);
      else if (containsCjk(word)) problems.push(`${path}: 英文词里还有中文："${word}"`);
    }
    for (const word of zh) if (typeof word !== "string" || !containsCjk(word)) problems.push(`${path}: 中文词不含中文："${String(word)}"`);
    return;
  }
  if (Array.isArray(zh)) {
    if (!Array.isArray(en) || en.length !== zh.length) return problems.push(`${path}: 英文数组长度与中文不同`);
    zh.forEach((item, index) => compare(`${path}[${index}]`, item, en[index], problems));
    return;
  }
  if (zh && typeof zh === "object") {
    if (!en || typeof en !== "object") return problems.push(`${path}: 英文不是对象`);
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    if (zhKeys.join() !== enKeys.join()) problems.push(`${path}: 键不一致（中文 ${zhKeys.join(",")} / 英文 ${enKeys.join(",")}）`);
    for (const key of zhKeys) compare(`${path}.${key}`, (zh as Record<string, unknown>)[key], (en as Record<string, unknown>)[key], problems);
    return;
  }
  if (zh !== en) problems.push(`${path}: 值不一致`);
}

test("每个文案模块都用 pickCopy / defineCopy 同时登记中英两份", () => {
  const missing = copyFiles.filter((file) => !/\b(pickCopy|defineCopy)\(/.test(readFileSync(`${root}${file}`, "utf8")));
  assert.deepEqual(missing, [], `这些文案模块没有英文版：\n${missing.join("\n")}`);
  assert.ok(registeredCopies().size >= copyFiles.length);
});

test("英文版完整：不为空、不含中文、不与中文相同，函数两种语言都能生成", () => {
  const problems: Problem[] = [];
  for (const [name, pair] of registeredCopies()) compare(name, pair.zh, pair.en, problems);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("检查本身能发现漏译：中文原样、残留中文、改掉标识符都会报错", () => {
  const problems: Problem[] = [];
  compare("sample", { a: "书架", b: "guide", c: (n: number) => `${n} 道` }, { a: "书架", b: "guided", c: (n: number) => `${n} 道` }, problems);
  assert.equal(problems.length, 3, problems.join("\n"));
});

test("CopyShape 让英文版与中文版同形（类型层面，缺键时 typecheck 失败）", () => {
  const zh = { title: "书架", count: (n: number) => `${n} 道` } as const;
  const en: CopyShape<typeof zh> = { title: "Shelf", count: (n) => `${n}` };
  // @ts-expect-error 缺少 count
  const missing: CopyShape<typeof zh> = { title: "Shelf" };
  // @ts-expect-error 多出一个键
  const extra: CopyShape<typeof zh> = { title: "Shelf", count: (n: number) => `${n}`, other: "x" };
  void missing; void extra;
  const pair = defineCopy("test:shape", { zh, en });
  assert.equal(copyFor(pair, "en").title, "Shelf");
  assert.equal(copyFor(pair, "zh").title, "书架");
});

test("默认语言：中文系统用中文，其他用英文；没有浏览器环境时保持中文", () => {
  assert.equal(detectLocale(["zh-CN", "en-US"]), "zh");
  assert.equal(detectLocale(["zh-TW"]), "zh");
  assert.equal(detectLocale(["en-GB", "zh-CN"]), "en");
  assert.equal(detectLocale(["fr-FR"]), "en");
  assert.equal(detectLocale([]), "zh");
  assert.equal(detectLocale(undefined), "zh");
  assert.equal(getLocale(), "zh");
  assert.equal(intlLocale("en"), "en-US");
  assert.equal(intlLocale("zh"), "zh-CN");
});
