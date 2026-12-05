import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import type * as AST from "@babel/types";

const root = fileURLToPath(new URL("../", import.meta.url));
const rawModules = new Set([
  "shared/nodeEvaluationText.ts", "shared/solveReply.ts", "shared/studyAnswerText.ts",
]);
const selectedExports = new Map([
  ["shared/diagramMessage.ts", new Set(["projectDiagramMessage"])],
  ["shared/teachingReply.ts", new Set(["createTeachingReplyProjector"])],
  ["src/ai/studyApi.ts", new Set(["readStudyApiStream"])],
]);
// Structured restore/render helpers and the title/transcript helpers are not
// raw teaching-reply parsers. First explain JSON projection belongs in src/ai;
// its canonical JSON parsing stays outside the teaching projection boundary.
const permitted = (file: string) => file.startsWith("src/ai/")
  || file.startsWith("src/history/") || file === "src/history.ts"
  || file === "src/explain/explainHistory.ts" || file === "src/solve/evaluationMarker.ts";

type Binding = { module: string; name: string } | { expression: AST.Expression };
type Dependency = { module: string; names: string[]; node: AST.Node };
type Module = {
  source: AST.File;
  bindings: Map<string, Binding>;
  exports: Map<string, Binding | null>;
  stars: string[];
  dependencies: Dependency[];
};

function visit(node: AST.Node, callback: (node: AST.Node) => void): void {
  callback(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child === "object" && typeof child.type === "string") visit(child, callback);
    } else if (value && typeof value === "object" && "type" in value && typeof value.type === "string") visit(value as AST.Node, callback);
  }
}

function unwrapped(expression: AST.Expression): AST.Expression {
  while (expression.type === "ParenthesizedExpression" || expression.type === "TSAsExpression"
    || expression.type === "TSTypeAssertion" || expression.type === "TSNonNullExpression"
    || expression.type === "TSSatisfiesExpression") expression = expression.expression;
  return expression;
}

function literal(expression: AST.Expression, source: AST.File, seen = new Set<string>()): string | undefined {
  expression = unwrapped(expression);
  if (expression.type === "StringLiteral") return expression.value;
  if (expression.type === "TemplateLiteral" && !expression.expressions.length) return expression.quasis[0].value.cooked ?? undefined;
  if (expression.type === "BinaryExpression" && expression.operator === "+") {
    const left = expression.left.type !== "PrivateName" ? literal(expression.left, source, seen) : undefined;
    const right = literal(expression.right, source, seen);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (expression.type !== "Identifier" || seen.has(expression.name)) return undefined;
  const name = expression.name;
  seen = new Set(seen).add(name);
  let initializer: AST.Expression | undefined;
  visit(source, node => {
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.id.name === name && node.init) initializer = node.init;
  });
  return initializer && literal(initializer, source, seen);
}

const externalName = (name: AST.Identifier | AST.StringLiteral) => name.type === "Identifier" ? name.name : name.value;
const runtimeKind = (kind: string | null | undefined) => kind !== "type" && kind !== "typeof";

function analyze(sources: Map<string, string>): string[] {
  const modules = new Map<string, Module>();
  const issues: string[] = [];
  const resolve = (file: string, specifier: string) => {
    if (!specifier.startsWith(".")) return undefined;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}/index.ts`];
    if (/\.jsx?$/.test(base)) candidates.push(base.replace(/\.jsx?$/, ".ts"), base.replace(/\.jsx?$/, ".tsx"));
    return candidates.find(candidate => sources.has(candidate) || rawModules.has(candidate) || selectedExports.has(candidate));
  };
  const location = (file: string, node: AST.Node) => `${file}:${node.loc?.start.line || 1}`;

  for (const [file, text] of sources) {
    const source = parse(text, { sourceType: "module", plugins: file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"] });
    const module: Module = { source, bindings: new Map(), exports: new Map(), stars: [], dependencies: [] };
    modules.set(file, module);
    const dependency = (specifier: string, names: string[], node: AST.Node) => {
      const target = resolve(file, specifier);
      if (target && names.length) module.dependencies.push({ module: target, names, node });
      return target;
    };
    const declaration = (node: AST.Declaration, exported: boolean) => {
      if (node.type === "VariableDeclaration") for (const item of node.declarations) {
        if (item.id.type !== "Identifier") continue;
        if (item.init) module.bindings.set(item.id.name, { expression: item.init });
        if (exported) module.exports.set(item.id.name, item.init ? { expression: item.init } : null);
      }
      if (exported && (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id)
        module.exports.set(node.id.name, null);
    };
    for (const statement of source.program.body) {
      if (statement.type === "ImportDeclaration" && runtimeKind(statement.importKind)) {
        const names = statement.specifiers.length ? statement.specifiers.filter(specifier => specifier.type !== "ImportSpecifier" || runtimeKind(specifier.importKind))
          .map(specifier => specifier.type === "ImportNamespaceSpecifier" ? "*" : specifier.type === "ImportDefaultSpecifier" ? "default" : externalName(specifier.imported)) : ["*"];
        const target = dependency(statement.source.value, names, statement);
        if (target) for (const specifier of statement.specifiers) {
          if (specifier.type === "ImportSpecifier" && !runtimeKind(specifier.importKind)) continue;
          module.bindings.set(specifier.local.name, { module: target, name: specifier.type === "ImportNamespaceSpecifier" ? "*"
            : specifier.type === "ImportDefaultSpecifier" ? "default" : externalName(specifier.imported) });
        }
      } else if (statement.type === "ExportAllDeclaration" && runtimeKind(statement.exportKind)) {
        const target = dependency(statement.source.value, ["*"], statement);
        if (target) module.stars.push(target);
      } else if (statement.type === "ExportNamedDeclaration" && runtimeKind(statement.exportKind)) {
        if (statement.declaration) declaration(statement.declaration, true);
        const names = statement.specifiers.filter(specifier => specifier.type !== "ExportSpecifier" || runtimeKind(specifier.exportKind))
          .map(specifier => specifier.type === "ExportSpecifier" ? externalName(specifier.local) : "*");
        const target = statement.source && dependency(statement.source.value, names, statement);
        for (const specifier of statement.specifiers) {
          if (specifier.type === "ExportSpecifier" && !runtimeKind(specifier.exportKind)) continue;
          const name = specifier.type === "ExportSpecifier" ? externalName(specifier.local) : "*";
          module.exports.set(externalName(specifier.exported), target ? { module: target, name }
            : { expression: { type: "Identifier", name } });
        }
      } else if (statement.type === "TSImportEqualsDeclaration" && runtimeKind(statement.importKind)
        && statement.moduleReference.type === "TSExternalModuleReference") {
        const target = dependency(statement.moduleReference.expression.value, ["*"], statement);
        if (target) module.bindings.set(statement.id.name, { module: target, name: "*" });
      } else if (statement.type === "ExportDefaultDeclaration") {
        module.exports.set("default", statement.declaration.type === "FunctionDeclaration" || statement.declaration.type === "ClassDeclaration"
          || statement.declaration.type === "TSDeclareFunction" ? null : { expression: statement.declaration });
      } else if (statement.type === "VariableDeclaration") declaration(statement, false);
    }
    visit(source, node => {
      let argument: AST.Expression | undefined;
      if (node.type === "ImportExpression") argument = node.source;
      if (node.type === "CallExpression" && (node.callee.type === "Import" || (node.callee.type === "Identifier" && node.callee.name === "require"))) {
        const first = node.arguments[0];
        if (first && first.type !== "SpreadElement" && first.type !== "ArgumentPlaceholder") argument = first;
      }
      if (!argument) return;
      const specifier = literal(argument, source);
      if (specifier) dependency(specifier, ["*"], node);
      else if (file.startsWith("src/") && !permitted(file))
        issues.push(`${location(file, node)}: unresolved runtime module import cannot verify teaching boundary`);
    });
  }

  const tagsFor = (file: string, name: string, seen = new Set<string>()): Set<string> => {
    const key = `${file}#${name}`;
    if (seen.has(key)) return new Set();
    seen = new Set(seen).add(key);
    if (rawModules.has(file)) return new Set([`raw:${file}`]);
    const result = new Set<string>();
    if (selectedExports.get(file)?.has(name) || (name === "*" && selectedExports.has(file))) result.add(`raw:${file}`);
    if (file === "src/ai/studyApi.ts" && (name === "askClaude" || name === "*")) result.add("askClaude");
    const module = modules.get(file);
    if (!module) return result;
    const expressions = new Set<AST.Expression>();
    const add = (tags: Set<string>) => tags.forEach(tag => result.add(tag));
    const fromExpression = (expression: AST.Expression): Set<string> => {
      expression = unwrapped(expression);
      if (expressions.has(expression)) return new Set();
      expressions.add(expression);
      if (expression.type === "Identifier") return fromBinding(module.bindings.get(expression.name));
      if (expression.type === "MemberExpression" && expression.object.type === "Identifier") {
        const binding = module.bindings.get(expression.object.name);
        const property = !expression.computed && expression.property.type === "Identifier" ? expression.property.name
          : expression.computed && expression.property.type === "StringLiteral" ? expression.property.value : undefined;
        if (binding && "module" in binding && binding.name === "*" && property) return tagsFor(binding.module, property, seen);
      }
      return new Set();
    };
    const fromBinding = (binding: Binding | null | undefined): Set<string> => !binding ? new Set()
      : "module" in binding ? tagsFor(binding.module, binding.name, seen) : fromExpression(binding.expression);
    if (name === "*") for (const binding of module.exports.values()) add(fromBinding(binding));
    else add(fromBinding(module.exports.get(name)));
    for (const target of module.stars) add(tagsFor(target, name, seen));
    return result;
  };

  for (const [file, module] of modules) {
    if (!file.startsWith("src/") || permitted(file)) continue;
    for (const dependency of module.dependencies) for (const name of dependency.names) {
      if ([...tagsFor(dependency.module, name)].some(tag => tag.startsWith("raw:"))) {
        issues.push(`${location(file, dependency.node)}: raw teaching tool ${dependency.module}#${name}`);
        break;
      }
    }
    visit(module.source, node => {
      if (node.type !== "CallExpression" || node.callee.type === "V8IntrinsicIdentifier" || node.callee.type === "Super" || node.callee.type === "Import") return;
      const expression = unwrapped(node.callee);
      let tags = new Set<string>();
      if (expression.type === "Identifier") {
        const binding = module.bindings.get(expression.name);
        if (binding && "module" in binding) tags = tagsFor(binding.module, binding.name);
      } else if (expression.type === "MemberExpression" && !expression.computed && expression.object.type === "Identifier" && expression.property.type === "Identifier") {
        const binding = module.bindings.get(expression.object.name);
        if (binding && "module" in binding) tags = tagsFor(binding.module, expression.property.name);
      }
      if (!tags.has("askClaude")) return;
      const mode = node.arguments[2];
      const modeName = mode && mode.type !== "SpreadElement" && mode.type !== "ArgumentPlaceholder" ? literal(mode, module.source) : undefined;
      if (modeName === "batch_check") return;
      const argument = node.arguments[5];
      if (!argument) {
        issues.push(`${location(file, node)}: ordinary askClaude must opt into replyContext and onReply`);
        return;
      }
      const options = argument.type !== "SpreadElement" && argument.type !== "ArgumentPlaceholder" ? unwrapped(argument) : undefined;
      if (options?.type !== "ObjectExpression") {
        issues.push(`${location(file, node)}: askClaude options must be explicit at teaching boundary`);
        return;
      }
      const property = (name: string) => options.properties.find(item => item.type !== "SpreadElement"
        && ((!item.computed && item.key.type === "Identifier" && item.key.name === name) || (item.key.type === "StringLiteral" && item.key.value === name)));
      if (property("onDelta")) {
        issues.push(`${location(file, node)}: askClaude legacy onDelta is forbidden`);
        return;
      }
      const structured = property("timingStructured");
      const structuredFirst = file === "src/explain/useExplainSession.ts" && modeName === "explain"
        && structured?.type === "ObjectProperty" && structured.value.type === "BooleanLiteral" && structured.value.value;
      if (property("onStructuredDelta") && !structuredFirst) {
        issues.push(`${location(file, node)}: structured delta is only for first explain JSON feedback`);
        return;
      }
      if (options.properties.some(item => item.type === "SpreadElement")) {
        issues.push(`${location(file, node)}: spread askClaude options cannot verify teaching boundary`);
        return;
      }
      const phase = property("phase");
      const discovery = phase?.type === "ObjectProperty" && literal(phase.value as AST.Expression, module.source) === "question_extraction";
      if (discovery || (structuredFirst && property("onStructuredDelta"))) return;
      const activeProperty = (name: string) => {
        const item = property(name);
        if (item?.type === "ObjectMethod") return true;
        if (item?.type !== "ObjectProperty" || item.value.type === "AssignmentPattern") return false;
        const value = unwrapped(item.value as AST.Expression);
        return value.type !== "NullLiteral" && !(value.type === "Identifier" && value.name === "undefined");
      };
      if (!activeProperty("replyContext") || !activeProperty("onReply"))
        issues.push(`${location(file, node)}: ordinary askClaude must opt into replyContext and onReply`);
    });
  }
  return issues;
}

async function projectSources(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const walk = async (directory: string) => {
    const entries = await readdir(path.join(root, directory), { withFileTypes: true });
    await Promise.all(entries.map(async entry => {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(entry.name)) result.set(file, await readFile(path.join(root, file), "utf8"));
    }));
  };
  await Promise.all([walk("src"), walk("shared")]);
  return result;
}

test("teaching raw tools stay in the API/history/request-context boundary", async () => {
  const sources = await projectSources();
  assert.ok(sources.size > 100);
  for (const file of ["src/chat/useChatThread.ts", "src/explain/useExplainSession.ts", "src/solve/useSolveSession.ts"])
    assert.ok(sources.has(file), file);
  assert.deepEqual(analyze(sources), []);
});

const fixture = (...entries: Array<[string, string]>) => new Map(entries);
const rawImport = 'import { stripNodeEvaluationText as clean } from "../../shared/nodeEvaluationText.ts";';

for (const [name, source] of [
  ["named alias", rawImport],
  ["namespace", 'import * as reply from "../../shared/solveReply.ts";'],
  ["side effect", 'import "../../shared/studyAnswerText.ts";'],
  ["named reexport", 'export { visibleStudyAnswer as project } from "../../shared/studyAnswerText.ts";'],
  ["star reexport", 'export * from "../../shared/solveReply.ts";'],
  ["dynamic import", 'const reply = await import("../../shared/nodeEvaluationText.ts");'],
  ["dynamic constant", 'const target = "../../shared/" + "studyAnswerText.ts"; await import(target);'],
  ["require", 'const reply = require("../../shared/solveReply.ts");'],
  ["import equals", 'import reply = require("../../shared/solveReply.ts");'],
  ["diagram projection", 'import { projectDiagramMessage } from "../../shared/diagramMessage.ts";'],
  ["shared projector", 'import { createTeachingReplyProjector } from "../../shared/teachingReply.ts";'],
  ["low-level API bypass", 'import { readStudyApiStream } from "../ai/studyApi.ts";'],
] as const) test(`AST guard rejects mutation: ${name}`, () => {
  assert.ok(analyze(fixture(["src/chat/mutation.ts", source])).some(issue => issue.includes("raw teaching tool")));
});

test("AST guard follows raw exports through permitted modules and aliases", () => {
  for (const exportBody of [
    'export { visibleStudyAnswer as projection } from "../../shared/studyAnswerText.ts";',
    'export * from "../../shared/studyAnswerText.ts";',
    'import { visibleStudyAnswer } from "../../shared/studyAnswerText.ts"; export { visibleStudyAnswer as projection };',
    'import * as raw from "../../shared/studyAnswerText.ts"; export const projection = raw.visibleStudyAnswer;',
    'export * as projection from "../../shared/studyAnswerText.ts";',
  ]) {
    const name = exportBody.startsWith("export * from") ? "visibleStudyAnswer" : "projection";
    const sources = fixture(["src/history/rawBarrel.ts", exportBody],
      ["src/chat/mutation.ts", `import { ${name} as display } from "../history/rawBarrel.ts";`]);
    assert.equal(analyze(sources).length, 1, exportBody);
  }
});

test("AST guard keeps type-only imports, structured diagram helpers and exact exceptions", () => {
  const sources = fixture(
    ["src/chat/allowed.ts", `
      import type { ParsedSolveReply } from "../../shared/solveReply.ts";
      import { type TeachingReplySnapshot } from "../../shared/teachingReply.ts";
      import { restoreDiagramMarkers, persistedDiagrams, studentDiagramText } from "../../shared/diagramMessage.ts";
      export type { ParsedSolveReply } from "../../shared/solveReply.ts";
      type Diagram = import("../../shared/diagramMessage.ts").StoredDiagram;
      const comment = 'import { visibleStudyAnswer } from "../../shared/studyAnswerText.ts"';
      // import { stripNodeEvaluationText } from "../../shared/nodeEvaluationText.ts";
    `],
    ["src/history/allowed.ts", rawImport],
    ["src/ai/allowed.ts", rawImport],
    ["src/solve/evaluationMarker.ts", rawImport],
    ["src/explain/explainHistory.ts", 'import { projectDiagramMessage } from "../../shared/diagramMessage.ts";'],
  );
  assert.deepEqual(analyze(sources), []);
  for (const file of ["src/historyFake.ts", "src/explain/historyFake.ts", "src/solve/evaluationMarkerFake.ts"]) {
    const prefix = file.split("/").length === 2 ? "../shared" : "../../shared";
    assert.equal(analyze(fixture([file, `import { stripNodeEvaluationText } from "${prefix}/nodeEvaluationText.ts";`])).length, 1);
  }
});

test("AST guard resolves extensionless and JS-suffixed TS imports", () => {
  for (const specifier of ["../../shared/nodeEvaluationText", "../../shared/nodeEvaluationText.js"])
    assert.equal(analyze(fixture(["src/chat/mutation.ts", `import { stripNodeEvaluationText } from "${specifier}";`])).length, 1);
});

test("AST guard rejects legacy delta and confines the structured JSON exception", () => {
  const call = (options: string, mode = '"explain"') => `
    import { askClaude as request } from "../ai/studyApi.ts";
    await request([], "math", ${mode}, "synthetic", "default", ${options} as any);
  `;
  assert.deepEqual(analyze(fixture(["src/explain/useExplainSession.ts", call('{ timingStructured: true, onStructuredDelta: () => {} }')])), []);
  for (const [file, source] of [
    ["src/chat/mutation.ts", call('{ onDelta: () => {} }')],
    ["src/chat/mutation.ts", call('{ onDelta() {} }')],
    ["src/chat/mutation.ts", call('{ ["onDelta"]: () => {} }')],
    ["src/chat/mutation.ts", call('{ timingStructured: true, onStructuredDelta: () => {} }')],
    ["src/explain/useExplainSession.ts", call('{ onStructuredDelta: () => {} }')],
    ["src/explain/useExplainSession.ts", call('{ timingStructured: true, onStructuredDelta: () => {} }', '"solve"')],
  ]) assert.equal(analyze(fixture([file, source])).length, 1, source);
});

test("AST guard follows renamed askClaude exports without banning safe API imports", () => {
  const sources = fixture(
    ["src/ai/barrel.ts", 'export { askClaude as request } from "./studyApi.ts";'],
    ["src/chat/mutation.ts", 'import { request as call } from "../ai/barrel.ts"; await call([], "math", "solve", "synthetic", "default", { onDelta: () => {} });'],
  );
  assert.equal(analyze(sources).length, 1);
  sources.set("src/chat/mutation.ts", 'import { request } from "../ai/barrel.ts"; await request([], "math", "solve", "synthetic", "default", { replyContext: { student: "", evaluation: false }, onReply: () => {} });');
  assert.deepEqual(analyze(sources), []);
});

test("AST guard rejects unresolvable dynamic modules and option spreads", () => {
  assert.equal(analyze(fixture(["src/chat/mutation.ts", 'await import(window.location.hash);'])).length, 1);
  const source = 'import { askClaude } from "../ai/studyApi.ts"; await askClaude([], "math", "solve", "synthetic", "default", { ...options });';
  assert.equal(analyze(fixture(["src/chat/mutation.ts", source])).length, 1);
});

test("AST guard requires ordinary teaching opt-in and rejects missing or literal-empty options", () => {
  const call = (options?: string) => `import { askClaude } from "../ai/studyApi.ts"; await askClaude([], "math", "solve", "synthetic", "default"${options ? `, ${options}` : ""});`;
  assert.deepEqual(analyze(fixture(["src/chat/allowed.ts", call('{ replyContext: { student: "", evaluation: false }, onReply: () => {} }')])), []);
  for (const options of [undefined, "{}", "{ onReply: () => {} }", '{ replyContext: { student: "", evaluation: false } }',
    "{ replyContext: undefined, onReply: () => {} }", "{ replyContext: null, onReply: () => {} }", "{ replyContext: {}, onReply: undefined }"]) {
    const issues = analyze(fixture(["src/chat/mutation.ts", call(options)]));
    assert.equal(issues.length, 1, options);
    assert.match(issues[0], /must opt into replyContext and onReply/);
  }
});

test("AST guard keeps explicit discovery/batch and first structured JSON outside teaching opt-in", () => {
  const sources = fixture(
    ["src/solve/discovery.ts", 'import { askClaude } from "../ai/studyApi.ts"; await askClaude([], "math", "solve", "synthetic", "default", { phase: "question_extraction" });'],
    ["src/check/batch.ts", 'import { askClaude } from "../ai/studyApi.ts"; await askClaude([], "math", "batch_check", "synthetic");'],
    ["src/explain/useExplainSession.ts", 'import { askClaude } from "../ai/studyApi.ts"; await askClaude([], "math", "explain", "synthetic", "default", { timingStructured: true, onStructuredDelta: () => {} });'],
  );
  assert.deepEqual(analyze(sources), []);
});
