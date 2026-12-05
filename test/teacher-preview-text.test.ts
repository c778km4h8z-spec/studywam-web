import test from "node:test";
import assert from "node:assert/strict";
import { teacherPreview } from "../src/home/teacherPreview.ts";

test("teacher previews remove complete and truncated LaTeX before clipping", () => {
  for (const formula of ["$\\mathrm{Fe}^{3+}$", "$$\\mathrm{Fe}^{3+}$$", "\\(\\mathrm{Fe}^{3+}\\)", "\\[\\mathrm{Fe}^{3+}\\]", "$\\mat", "$$\\mat", "\\(\\mat", "\\[\\mat"]) {
    const text = teacherPreview([{ role: "assistant", text: `先看氧化态。 ${formula} 然后比较。` }], false);
    assert.match(text, /先看氧化态/); assert.doesNotMatch(text, /\\|\$|mathrm|mat|Fe|3\+/);
  }
  assert.equal(teacherPreview([{ role: "assistant", text: "prefix " + "a".repeat(52) + "$\\mathrm{Fe}^{3+}$ suffix" }], false).includes("\\"), false);
});

test("teacher previews remove malformed tool payloads, other tags and raw commands", () => {
  for (const block of ['<present_choices">{"options":[{"label":"one"},{"label":"two"}]}</present_choices>', '< present_choices name="x">{"options":[]}', '<invoke name="x">private</invoke>', '<diagram>{"alt":"x","rejected":true}</diagram>']) {
    const text = teacherPreview([{ role: "assistant", text: "开始 " + block }], false);
    assert.equal(text, "开始"); assert.doesNotMatch(text, /present_choices|options|invoke|<|\\/);
  }
  assert.equal(teacherPreview([{ role: "assistant", text: "<b>比较</b> \\mathrm{Fe} 再判断" }], false), "比较 再判断");
});
