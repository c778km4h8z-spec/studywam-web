import test from "node:test";
import assert from "node:assert/strict";
import { speakerInitial } from "../src/teammates/speakerInitial.ts";

test("speaker badges stay distinct for prefixed Chinese nicknames", () => {
  assert.deepEqual(["小林", "小乔", "小安"].map(speakerInitial), ["林", "乔", "安"]);
  assert.equal(speakerInitial("老师"), "师");
  assert.equal(speakerInitial("Lin"), "L");
  assert.equal(speakerInitial("小"), "小");
  assert.equal(speakerInitial("  "), "");
});
