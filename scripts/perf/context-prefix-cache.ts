import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { capturePrefixFixture, PREFIX_SCENARIOS } from "../../test/support-system-prefix.ts";
import { estimateProviderReservation, resolveProviderTokenPricing } from "../../shared/providerTokenBilling.ts";

type Capture = { scenario: typeof PREFIX_SCENARIOS[number];
  first: Awaited<ReturnType<typeof capturePrefixFixture>>;
  changedMemory: Awaited<ReturnType<typeof capturePrefixFixture>> };

const captures: Capture[] = [];
for (const scenario of PREFIX_SCENARIOS) captures.push({ scenario,
  first: await capturePrefixFixture({ scenario }),
  changedMemory: await capturePrefixFixture({ scenario, memory: "MEMORY-B: explain the reason before a number example" }),
});
const [action, input, output] = process.argv.slice(2);
if (action === "capture" && input) {
  await writeFile(input, JSON.stringify(captures, null, 2) + "\n");
} else if (action === "compare" && input && output) {
  const baseline = JSON.parse(await readFile(input, "utf8")) as Capture[];
  assert.deepEqual(baseline.map(item => item.scenario), [...PREFIX_SCENARIOS]);
  const commonPrefix = (a: string, b: string) => {
    let index = 0;
    while (index < a.length && index < b.length && a[index] === b[index]) index++;
    return index;
  };
  const inputBound = ({ request, system }: Capture["first"]) => estimateProviderReservation({
    messages: request.messages.slice(1), system: request.tools ? `${system}\n${JSON.stringify(request.tools)}` : system,
    imageCount: 0, maxTokens: request.max_tokens,
    pricing: resolveProviderTokenPricing("deepseek", request.model),
  }).inputTokenEstimate;
  const rows = captures.map((after, index) => {
    const before = baseline[index];
    assert.deepEqual(before.first.request.messages.slice(1), after.first.request.messages.slice(1));
    assert.deepEqual(before.first.request.tools, after.first.request.tools);
    assert.equal(before.first.request.max_tokens, after.first.request.max_tokens);
    const beforePrefix = commonPrefix(before.first.system, before.changedMemory.system);
    const afterPrefix = commonPrefix(after.first.system, after.changedMemory.system);
    return { scenario: after.scenario,
      systemCharactersBefore: before.first.system.length, systemCharactersAfter: after.first.system.length,
      inputTokenUpperBoundBefore: inputBound(before.first), inputTokenUpperBoundAfter: inputBound(after.first),
      commonPrefixCharactersBefore: beforePrefix, commonPrefixCharactersAfter: afterPrefix,
      commonPrefixPercentBefore: Number((100 * beforePrefix / before.first.system.length).toFixed(2)),
      commonPrefixPercentAfter: Number((100 * afterPrefix / after.first.system.length).toFixed(2)),
    };
  });
  const report = { schemaVersion: 1,
    measurement: "Offline real-handler requests with synthetic I/O. Ten captured requests per revision; not live model quality or cache hits.",
    characterUnit: "UTF-16 code units; longest identical system prefix across a student-memory edit",
    tokenEstimate: "Existing billing reservation upper bound (one character per token), including tool definitions; not DeepSeek tokenization",
    productionCache: { beforeRequests: 0, afterRequests: 0, beforeCachedInputTokenRatio: null, afterCachedInputTokenRatio: null },
    rows };
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.table(rows);
} else {
  throw new Error("Usage: context-prefix-cache.ts capture SNAPSHOT.json | compare BEFORE.json REPORT.json");
}
