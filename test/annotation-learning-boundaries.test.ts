import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sm2Update, MASTERED_INTERVAL_DAYS } from "../shared/sm2.ts";
import { sm2Update as compatibilitySm2, MASTERED_INTERVAL_DAYS as compatibilityMastered } from "../src/study/sm2.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
test("Worker learning rules and their transitive dependencies stay in shared; old client paths forward the same implementation", () => {
  assert.equal(sm2Update, compatibilitySm2);
  assert.equal(MASTERED_INTERVAL_DAYS, compatibilityMastered);
  const seen = new Set<string>();
  const check = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    assert.ok(relative(root, file).startsWith("shared/"), file);
    const text = readFileSync(file, "utf8");
    for (const [, dependency] of text.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      if (dependency.startsWith(".")) check(resolve(dirname(file), dependency));
    }
  };
  check(resolve(root, "shared/annotationLearningProjection.ts"));
  check(resolve(root, "shared/sm2.ts"));
  const handler = readFileSync(resolve(root, "cloudflare/api/annotationLearning/handler.ts"), "utf8");
  assert.doesNotMatch(handler, /from\s+["'][^"']*src\//);
});

test("the deferred review hook is absent and the live runtime does not invoke it", () => {
  const runtime = readFileSync(resolve(root, "src/review/useReviewRuntime.ts"), "utf8");
  assert.doesNotMatch(runtime, /useAnnotationLearningReviews|annotationReviewItems/);
  assert.equal(existsSync(resolve(root, "src/review/useAnnotationLearningReviews.ts")), false);
});
