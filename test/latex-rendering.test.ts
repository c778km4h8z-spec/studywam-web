import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parse } from "@babel/parser";
import type * as AST from "@babel/types";

/*
 * LaTeX 渲染覆盖（V2 Phase 3 追加）
 *
 * 线上缺陷：题目卡片把 `question.stem` 直接渲染，页面上出现 `$A=\begin{pmatrix}...`
 * 这种原文。根因不是 MathText 解析不了，而是**某个渲染点漏了 MathText**。
 * 这类漏点靠肉眼查不完，所以这里做机器扫描。
 *
 * 规则：凡是把"用户或模型写的自然语言正文"渲染进 JSX 的地方，都必须经过
 * MathText；只有下面这些明确的例外可以裸渲染：
 *   - 表单控件的 value / placeholder / aria-label / title / alt
 *   - 我们自己写死的界面文案
 *   - 已经过 MathText 的变量（summary 之类的中间量在调用点处理）
 */

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (/\.(jsx|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const componentFiles = await walk(srcDir);

/** 承载用户/模型正文的字段名。 */
const PROSE_FIELDS = [
  "problem", "stem", "front", "back", "displayText", "explanation",
  "feedbackRaw", "rawText", "conclusion", "answer",
];

/** 属性位置出现这些字段是安全的（不进正文）。 */
const SAFE_ATTRS = new Set([
  "aria-label", "aria-describedby", "title", "alt", "placeholder", "value", "htmlFor", "id", "key", "name",
  "label", "imageLabel", "sendLabel", "voiceLabel", "ariaLabel", "inputLabel",
]);

function rel(file: string): string {
  return path.relative(fileURLToPath(new URL("..", import.meta.url)), file);
}

function visit(node: AST.Node, parents: AST.Node[], callback: (node: AST.Node, parents: AST.Node[]) => void): void {
  callback(node, parents);
  const next = [...parents, node];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child === "object" && typeof child.type === "string") visit(child, next, callback);
    } else if (value && typeof value === "object" && "type" in value && typeof value.type === "string") visit(value as AST.Node, next, callback);
  }
}

function unwrapped(expression: AST.Expression): AST.Expression {
  while (expression.type === "ParenthesizedExpression" || expression.type === "TSAsExpression"
    || expression.type === "TSTypeAssertion" || expression.type === "TSNonNullExpression"
    || expression.type === "TSSatisfiesExpression") expression = expression.expression;
  return expression;
}

function binds(node: AST.Node, name: string): boolean {
  if (node.type === "Identifier") return node.name === name;
  if (node.type === "RestElement") return binds(node.argument, name);
  if (node.type === "AssignmentPattern") return binds(node.left, name);
  if (node.type === "ObjectPattern") return node.properties.some(property =>
    binds(property.type === "RestElement" ? property.argument : property.value, name));
  if (node.type === "ArrayPattern") return node.elements.some(item => item && binds(item, name));
  if (node.type === "TSParameterProperty") return binds(node.parameter, name);
  return false;
}

/** 只沿真实导入、const 别名和文案数组 map 参数追踪，不能靠变量叫 copy 就放行。 */
function isUiCopy(expression: AST.Expression, parents: AST.Node[], file: string, seen = new Set<AST.Node>()): boolean {
  expression = unwrapped(expression);
  if (seen.has(expression)) return false;
  seen = new Set(seen).add(expression);
  if (expression.type === "MemberExpression" || expression.type === "OptionalMemberExpression")
    return expression.object.type !== "Super" && isUiCopy(expression.object, parents, file, seen);
  if (expression.type !== "Identifier") return false;
  const name = expression.name;
  for (let index = parents.length - 1; index >= 0; index--) {
    const scope = parents[index];
    if (scope.type === "Program" || scope.type === "BlockStatement") {
      for (const statement of scope.body) {
        if (statement.type === "ImportDeclaration" && statement.specifiers.some(specifier => specifier.local.name === name)) {
          if (statement.importKind === "type" || statement.specifiers.some(specifier => specifier.local.name === name
            && specifier.type === "ImportSpecifier" && specifier.importKind === "type")) return false;
          const directory = path.dirname(path.resolve(path.dirname(file), statement.source.value));
          return directory === path.join(srcDir, "copy") || directory === path.resolve(srcDir, "../shared/copy");
        }
        const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
        if ((declaration?.type === "FunctionDeclaration" || declaration?.type === "ClassDeclaration") && declaration.id?.name === name) return false;
        if (declaration?.type !== "VariableDeclaration") continue;
        const binding = declaration.declarations.find(item => binds(item.id, name));
        if (binding) return binding.id.type === "Identifier" && declaration.kind === "const" && !!binding.init
          && isUiCopy(binding.init, parents.slice(0, index + 1), file, seen);
      }
    }
    if (scope.type === "CatchClause" && scope.param && binds(scope.param, name)) return false;
    if (scope.type === "ArrowFunctionExpression" || scope.type === "FunctionExpression" || scope.type === "FunctionDeclaration"
      || scope.type === "ObjectMethod" || scope.type === "ClassMethod" || scope.type === "ClassPrivateMethod") {
      // 参数遮蔽同名导入；只有文案数组 .map 的第一项参数继承文案来源。
      if (!scope.params.some(parameter => binds(parameter, name))) continue;
      const call = parents[index - 1];
      return scope.params[0]?.type === "Identifier" && scope.params[0].name === name
        && call?.type === "CallExpression" && call.arguments[0] === scope
        && call.callee.type === "MemberExpression" && !call.callee.computed
        && call.callee.property.type === "Identifier" && call.callee.property.name === "map"
        && call.callee.object.type !== "Super" && isUiCopy(call.callee.object, parents.slice(0, index), file, seen);
    }
  }
  return false;
}

function bareProse(source: string, file: string): string[] {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const lines = source.split("\n");
  const offenders: string[] = [];
  visit(ast, [], (node, parents) => {
    if (node.type !== "JSXExpressionContainer" || node.expression.type === "JSXEmptyExpression") return;
    const expression = unwrapped(node.expression);
    if (expression.type !== "MemberExpression" && expression.type !== "OptionalMemberExpression") return;
    const field = !expression.computed && expression.property.type === "Identifier" ? expression.property.name
      : expression.computed && expression.property.type === "StringLiteral" ? expression.property.value : undefined;
    if (!field || !PROSE_FIELDS.includes(field)) return;
    const parent = parents.at(-1);
    if (parent?.type === "JSXAttribute" && parent.name.type === "JSXIdentifier") {
      if (SAFE_ATTRS.has(parent.name.name) || /^on[A-Z]/.test(parent.name.name)) return;
      const opening = parents.at(-2);
      if (parent.name.name === "text" && opening?.type === "JSXOpeningElement"
        && opening.name.type === "JSXIdentifier" && ["MathText", "RichText"].includes(opening.name.name)) return;
    }
    if (isUiCopy(expression, parents, file)) return;
    const line = node.loc?.start.line ?? 1;
    offenders.push(`${rel(file)}:${line}  ${lines[line - 1].trim().slice(0, 110)}`);
  });
  return offenders;
}

test("题目 / 作答 / 卡片 / 历史正文都必须经过 MathText 渲染", async () => {
  const offenders: string[] = [];

  for (const file of componentFiles) {
    const source = await readFile(file, "utf8");
    offenders.push(...bareProse(source, file));
  }

  assert.deepEqual(offenders, [], `这些地方把正文裸渲染了，会显示 $...$ 原文：\n${offenders.join("\n")}`);
});

const fixtureFile = path.join(srcDir, "fixtures", "Prose.tsx");

test("正文扫描区分 JSX 属性、内联事件和真正经过 MathText 的正文", () => {
  const source = `
    const view = <>
      <input value={question.stem} placeholder={question.answer} />
      <button onClick={() => { const back = card.back; consume(back); }}>Back</button>
      <button onClick={actions.answer}>Answer</button>
      <MathText text={question.stem} />
      <RichText text={card.back} />
    </>;
  `;
  assert.deepEqual(bareProse(source, fixtureFile), []);
});

test("文案来源可以沿导入别名、分区和数组追踪，内联事件里的花括号不改变判断", () => {
  const source = `
    import { notionCopy as labels } from "../copy/notion.ts";
    const copy = labels.import;
    const view = <>
      <button onClick={() => { setStep("search"); setPreview(null); }}>{copy.back}</button>
      {labels.faqs.map(faq => <p>{faq.answer}</p>)}
    </>;
  `;
  assert.deepEqual(bareProse(source, fixtureFile), []);
});

test("裸正文不会被同一行的安全属性、MathText 或 return 隐藏", () => {
  for (const field of PROSE_FIELDS) {
    for (const source of [
      `const view = <p>{question.${field}}</p>;`,
      `const view = <p aria-label={question.${field}}>{question.${field}}</p>;`,
      `const view = <><MathText text={question.${field}} /><p>{question.${field}}</p></>;`,
      `function View() { return <p>{question.${field}}</p>; }`,
      `const view = <p>{question["${field}"]}</p>;`,
    ]) assert.equal(bareProse(source, fixtureFile).length, 1, source);
  }
});

test("叫 copy 的用户数据和遮蔽文案导入的参数仍必须经过 MathText", () => {
  for (const source of [
    `const copy = question; const view = <button onClick={() => { reset(); }}>{copy.back}</button>;`,
    `import { notionCopy as copy } from "../copy/notion.ts"; function View(copy) { return <p>{copy.answer}</p>; }`,
    `import { notionCopy as copy } from "../copy/notion.ts"; function View({ copy }) { return <p>{copy.answer}</p>; }`,
    `import { notionCopy as copy } from "../copy/notion.ts"; function View(copy = question) { return <p>{copy.answer}</p>; }`,
    `import { notionCopy as copy } from "../copy/notion.ts"; function View(input) { const { copy } = input; return <p>{copy.answer}</p>; }`,
    `import { notionCopy as labels } from "../copy/notion.ts"; function View(labels) { const copy = labels.import; return <p>{copy.back}</p>; }`,
    `import { question as copy } from "../data/questions.ts"; const view = <p>{copy.answer}</p>;`,
  ]) assert.equal(bareProse(source, fixtureFile).length, 1, source);
});

test("关键渲染点逐个确认接了 MathText", async () => {
  const expectations: Array<[string, RegExp]> = [
    // 做题页：题目卡片 stem（本次线上缺陷）
    ["src/solve/PendingQuestionsPanel.tsx", /question-choice-stem"><(MathText|RichText) text=\{question\.stem\}/],
    // 讲题检查：题目条（同一类漏点）
    ["src/explain/ProblemEditorBar.tsx", /msc-problem-bar-summary"><(MathText|RichText) text=\{summary\}/],
    // 错题本条目正文
    ["src/wrongBook/WrongBookEntryCard.tsx", /<MathText text=\{storedProblemText\(entry\.problem\)\}/],
    // 历史列表卡片不再单独渲染转录（History = continuation：点开就是完整的
    // 原始对话本身，LaTeX 渲染走的是下面这两条 WorkingLineTranscript 自己的
    // 契约，不需要历史列表再单独接一遍）。
    // Working Line 转录（提问 / 作答 / 开场）
    ["src/ui/WorkingLineTranscript.tsx", /<FoldableMessage text=\{turn\.assistant\.text\}[^\n]*\n\s*renderText=\{text => <DiagramText text=\{text\}[^\n]*renderText=\{part=><MathText text=\{part\}/],
    ["src/ui/WorkingLineTranscript.tsx", /<FoldableMessage text=\{turn\.student\.text\} renderText=\{text => <MathText text=\{text\}/],
    // 学习卡片正反面
    ["src/flashcards/FlashcardsPage.tsx", /msc-flashcard-front"><MathText text=\{c\.front\}/],
    ["src/flashcards/FlashcardsPage.tsx", /\{flashcardsCopy\.answerLabel\}<MathText text=\{c\.back\}/],
  ];

  for (const [file, pattern] of expectations) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(source, pattern, `${file} 的关键正文渲染点没有接 MathText`);
  }
});

test("MathText 能真正解析题目里常见的 LaTeX 形态", async () => {
  const { renderRichTextHtml, containsMathSyntax } = await import("../src/ui/mathText.ts");

  const cases: Array<[string, string, string | null]> = [
    ["行内公式", "求 $x^2+1=0$ 的根", "x^2+1=0"],
    ["矩阵 + 行内", "If $A=\\begin{pmatrix}1&-1\\\\0&1\\end{pmatrix}$ show that $A^n$", "\\begin{pmatrix}"],
    ["块级公式", "求证：$$\\int_0^1 x\\,dx=\\frac12$$", "\\int_0^1"],
    // 探针必须是"只在没解析时才会出现的 LaTeX 记号"，
    // 不能是渲染后的可见文本（\(a+b=1\) 渲染出来就是 a+b=1）。
    ["反斜杠括号", "已知 \\(a+b=1\\)", "\\("],
    ["转义加倍", "\\\\[E=mc^2\\\\]", null],
  ];

  // KaTeX 会把 LaTeX 原文放进 MathML 的 <annotation>（供读屏与复制用），
  // 那是正确的；这里只断言**可见文本**里不再有 LaTeX 原文。
  const visibleText = (html: string) =>
    html
      .replace(/<annotation[\s\S]*?<\/annotation>/g, "")
      .replace(/<[^>]*>/g, "");

  for (const [label, input, probe] of cases) {
    const html = renderRichTextHtml(input);
    assert.match(html, /katex/, `${label} 没有被渲染成公式`);
    if (probe) {
      assert.ok(
        !visibleText(html).includes(probe),
        `${label} 的 LaTeX 原文还在可见文本里（${probe}），说明没解析成功`,
      );
    }
  }

  assert.equal(containsMathSyntax("求 $x^2$ 的值"), true);
  assert.equal(containsMathSyntax("没有公式的一句话"), false);
});

test("解析不了的公式要退回可读文本，而不是抛错或吐原文", async () => {
  const { renderRichTextHtml } = await import("../src/ui/mathText.ts");
  const html = renderRichTextHtml("$\\notARealCommand{$ 后面还有正文");
  assert.equal(typeof html, "string");
  assert.ok(html.includes("后面还有正文"), "公式解析失败不能吞掉后面的正文");
});

test("题目文本里的 HTML 不被当作标签执行", async () => {
  const { renderRichTextHtml } = await import("../src/ui/mathText.ts");
  const html = renderRichTextHtml('题目 <img src=x onerror=alert(1)> 与 $x^2$');
  assert.ok(!html.includes("<img"), "题目正文里的标签必须被转义");
  assert.match(html, /&lt;img/);
});

test("RichText 包装在 MathText 缺失时退回纯文本，不让整页崩掉", async () => {
  const { createServer } = await import("vite");
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    // 两个页面都从 props 接收 MathText；缺失时必须仍然能渲染出正文
    for (const path of ["/src/solve/SolvePage.tsx", "/src/explain/ExplainPage.tsx"]) {
      const source = await readFile(new URL(`..${path}`, import.meta.url), "utf8");
      assert.match(source, /function RichText\(\{ text, MathText \}(: \{[^}]*\})?\)/, `${path} 缺少 RichText 兜底`);
      assert.match(source, /typeof MathText === "function"/, `${path} 的兜底没有做类型检查`);
    }
    const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx");
    const html = renderToString(React.createElement(MathText, { text: "求 $x^2$ 的值" }));
    assert.match(html, /katex/);
  } finally {
    await vite.close();
  }
});
