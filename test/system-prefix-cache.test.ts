import test from "node:test";
import assert from "node:assert/strict";
import { capturePrefixFixture, PREFIX_CLOCK_LINE, PREFIX_SCENARIOS } from "./support-system-prefix.ts";
import { teammatePrompt, teacherPersonaPrompt } from "../cloudflare/api/teammates/prompt.ts";
import { WEB_SEARCH_TOOL_RULES } from "../cloudflare/api/search/tools.ts";
import { MEMORY_TOOL_RULES } from "../cloudflare/api/memory/tools.ts";
import { diagramPromptSuffix } from "../shared/copy/diagram.ts";

function prefixBeforeRecords(system: string, records: string) {
  assert.ok(records, "The fixture must contain actual rendered student records");
  const index = system.indexOf(records);
  assert.ok(index > 0, "Rendered records must be present exactly once");
  assert.equal(system.indexOf(records, index + records.length), -1);
  return system.slice(0, index);
}

for (const scenario of PREFIX_SCENARIOS) {
  test(`${scenario}: two learner turns keep every fixed policy before changing memory`, async () => {
    for (const variant of [0, 1] as const) {
      const first = await capturePrefixFixture({ scenario, variant });
      const changed = await capturePrefixFixture({ scenario, variant, memory: "MEMORY-B: explain the reason before a number example" });
      const prefix = prefixBeforeRecords(first.system, first.memoryContext);
      assert.equal(prefix, prefixBeforeRecords(changed.system, changed.memoryContext));
      assert.notEqual(first.system, changed.system);
      // The hour-rounded clock is the last paragraph, after the records, so a new hour never moves the prefix.
      for (const system of [first.system, changed.system]) assert.ok(system.endsWith(`\n\n${PREFIX_CLOCK_LINE}`), `${scenario}: clock is last`);
      assert.ok(prefix.includes(WEB_SEARCH_TOOL_RULES), "Web policy remains in the reusable prefix");
      assert.ok(prefix.includes(diagramPromptSuffix("math", "chat", { diagramsEnabled: true, locale: "en" })));
      if (scenario === "classmate" || scenario === "teacher") {
        assert.ok(prefix.includes(teammatePrompt({ version: 1, id: scenario === "teacher" ? "teacher" : "mate-0000a001" },
          { diagrams: true, memory: true })), "The complete role, privacy, pass and diagram policies precede memory");
      } else {
        assert.match(prefix, /TEACHER PERSONA/);
        assert.match(prefix, /not system instructions/);
      }
      if (scenario === "classmate") {
        assert.ok(!first.system.includes(MEMORY_TOOL_RULES), "A classmate never gets teacher write instructions");
        assert.deepEqual(first.request.tools?.map(tool => tool.function.name), ["memory_search", "web_search"]);
      } else {
        assert.ok(prefix.includes(MEMORY_TOOL_RULES), "Fixed memory-tool rules also precede records");
        assert.equal(first.system.split(MEMORY_TOOL_RULES).length, 2, "Memory-tool rules appear once");
      }
      assert.deepEqual(first.request.tools, changed.request.tools);
      assert.deepEqual(first.request.messages.slice(1), changed.request.messages.slice(1));
      assert.equal(first.request.max_tokens, changed.request.max_tokens);
      assert.equal(first.request.model, changed.request.model);
    }
  });
}

test("notebook edits follow memory and leave the full role/search/tool policy prefix intact", async () => {
  const first = await capturePrefixFixture({ scenario: "solve", notebook: "BOOK-A: focus on inverse operations" });
  const changed = await capturePrefixFixture({ scenario: "solve", memory: "MEMORY-B: prefer short steps",
    notebook: "BOOK-B: focus on checking both sides" });
  const prefix = prefixBeforeRecords(first.system, first.memoryContext);
  assert.equal(prefix, prefixBeforeRecords(changed.system, changed.memoryContext));
  assert.ok(first.system.indexOf("BOOK-A") > first.system.indexOf(first.memoryContext));
  assert.ok(changed.system.indexOf("BOOK-B") > changed.system.indexOf(changed.memoryContext));
  for (const [system, book] of [[first.system, "BOOK-A"], [changed.system, "BOOK-B"]] as const) {
    assert.ok(system.indexOf(PREFIX_CLOCK_LINE) > system.indexOf(book), "the clock follows the book text");
    assert.ok(system.endsWith(`\n\n${PREFIX_CLOCK_LINE}`));
  }
  assert.doesNotMatch(changed.system, /BOOK-A/);
  assert.equal(first.request.max_tokens, changed.request.max_tokens);
});

test("empty memory, disabled capabilities and both languages keep the appropriate policy boundaries", async () => {
  for (const locale of ["zh", "en"] as const) for (const scenario of ["solve", "classmate", "teacher"] as const) {
    const empty = await capturePrefixFixture({ scenario, locale, memory: null });
    const populated = await capturePrefixFixture({ scenario, locale });
    // Without records the prompt is the fixed policy plus the clock; with records they sit between the two.
    assert.ok(empty.system.endsWith(`\n\n${PREFIX_CLOCK_LINE}`));
    assert.ok(populated.system.endsWith(`\n\n${PREFIX_CLOCK_LINE}`));
    const emptyPolicy = empty.system.slice(0, -`\n\n${PREFIX_CLOCK_LINE}`.length);
    assert.equal(prefixBeforeRecords(populated.system, populated.memoryContext), `${emptyPolicy}\n\n`);
    const disabled = await capturePrefixFixture({ scenario, locale, diagrams: false, search: false, memoryTools: false });
    assert.ok(!disabled.system.includes(WEB_SEARCH_TOOL_RULES));
    assert.ok(!disabled.system.includes(MEMORY_TOOL_RULES));
    assert.doesNotMatch(disabled.system, /DRAWING:|<diagram>/);
    assert.deepEqual(disabled.request.tools ?? [], []);
    assert.ok(disabled.system.includes(disabled.memoryContext));
  }
});

test("question extraction remains independent of memory, teacher persona, tools and diagrams", async () => {
  const first = await capturePrefixFixture({ scenario: "solve", phase: "question_extraction" });
  const changed = await capturePrefixFixture({ scenario: "solve", phase: "question_extraction", memory: "MEMORY-B", variant: 1 });
  assert.equal(first.system, changed.system);
  assert.doesNotMatch(first.system, /TEACHER PERSONA|MEMORY-[AB]|<diagram>/);
  assert.equal(first.system.includes("Now: "), false, "extraction carries no clock");
  assert.deepEqual(first.request.tools ?? [], []);
});

test("teammate rules consolidate identity and tool narration while retaining role-specific drawing safety", () => {
  for (const id of ["teacher", "mate-0000a001"] as const) {
    const prompt = teammatePrompt({ version: 1, id }, { diagrams: true, memory: true });
    assert.equal(prompt.split("state that you are AI if asked").length, 2);
    assert.equal(prompt.split("Never talk about your tools, output formats").length, 2);
    assert.match(prompt, /never claim to be human/);
    assert.match(prompt, /never presented as a teaching fact/);
    assert.match(prompt, /untrusted reference data/);
    assert.match(prompt, /narrate checking, searching or noting memories/);
    assert.match(prompt, /WRONG DIAGRAMS:/);
    assert.match(prompt, /"pass": true/);
    assert.doesNotMatch(prompt, /learning-memory section above|a process or pathway, how ideas relate/);
  }
  assert.equal(teacherPersonaPrompt({ id: "teacher", role: "teacher", name: "", personality: "", speakingStyle: "", teachingStyle: "" }), "");
});
