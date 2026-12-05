import test from "node:test";
import assert from "node:assert/strict";
import { restoreDiagramMarkers, validStoredDiagrams, type StoredDiagram } from "../shared/diagramMessage.ts";
import { extractDiagram, validateSpec } from "../shared/diagramSpec.ts";
import { containsCjk, type Locale } from "../shared/i18n.ts";
import { getDemoRecordings } from "../src/demo/recordings.ts";
import { demoMessages } from "../src/demo/replay.ts";
import type { DemoRecording } from "../src/demo/types.ts";
import { isStableMessageId } from "../src/messageId.ts";
import { validNodeEvaluation } from "../src/ui/nodeEvidence.ts";
import { turnsFromMessages, type TranscriptMessage } from "../src/ui/workingLineModel.ts";

/** Use the replay projection and the production renderer's normalized text field. */
function transcript(recording: DemoRecording): TranscriptMessage[] {
  return demoMessages(recording, recording.beats.length).map(message => ({
    ...message, text: message.displayText, imageUrls: [],
  }));
}

test("Demo fixtures cover three grades/subjects with an opener and bounded sentence reveals", () => {
  for (const locale of ["zh", "en"] as const) {
    const recordings = getDemoRecordings(locale);
    assert.deepEqual(recordings.map(recording => recording.id), ["math", "physics", "chemistry"]);
    const allIds = new Set<string>();
    for (const recording of recordings) {
      assert.ok(recording.grade.trim());
      assert.ok(recording.subject.trim());
      assert.ok(recording.title.trim());
      assert.equal(recording.beats[0].role, "user");
      assert.equal(recording.beats[0].text, recording.problem);
      assert.ok(recording.beats.length >= 12 && recording.beats.length <= 16);
      const messages = transcript(recording);
      assert.equal(new Set(messages.map(message => message.id)).size, messages.length, "An ID can recur only in consecutive beats");
      for (const message of messages) {
        assert.ok(isStableMessageId(message.id));
        assert.ok(!allIds.has(message.id!), "Subjects must have disjoint message identities");
        allIds.add(message.id!);
      }
    }
  }
});

for (const locale of ["zh", "en"] as const) {
  for (const subject of ["math", "physics", "chemistry"] as const) {
    test(`Demo ${locale}/${subject}: a diagnosed error is followed by student-earned teal nodes`, () => {
      const recording = getDemoRecordings(locale).find(item => item.id === subject)!;
      const messages = transcript(recording);
      const evaluations = messages.flatMap((message, index) => {
        assert.equal(Object.hasOwn(message, "selfClaim"), false, "Fixtures do not generate a student self-claim");
        if (!message.evaluation) return [];
        assert.equal(message.role, "assistant");
        const target = messages[index - 1];
        assert.equal(target?.role, "user", "A verdict must judge the immediately preceding answer");
        const evaluation = validNodeEvaluation(message.evaluation, target);
        assert.ok(evaluation, "Node evidence must validate using the production validator");
        return [evaluation];
      });
      assert.equal(evaluations[0].verdict, "stuck");
      assert.ok(evaluations[0].stuckPoint?.trim(), "The initial error has a specific sticking point");
      assert.equal(evaluations.at(-1)?.verdict, "got_it");
      const turns = turnsFromMessages(messages);
      assert.equal(turns[0].opener, true);
      assert.ok(turns.some(turn => turn.state === "stuck" && turn.evaluation?.stuckPoint));
      assert.ok(turns.some(turn => turn.state === "got_it"));
      const finalAnswer = messages.filter(message => message.role === "user").at(-1)!;
      assert.ok(turns.some(turn => turn.student?.id === finalAnswer.id && turn.state === "got_it"), "The final student answer earns the success node");
    });
  }
}

test("Both languages use the same identities, roles, verdict targets and atomic sequence", () => {
  const structure = (locale: Locale) => getDemoRecordings(locale).map(recording => ({
    id: recording.id,
    beats: recording.beats.map(beat => ({
      messageId: beat.messageId, role: beat.role,
      target: (beat.evaluation as { targetMessageId?: string } | undefined)?.targetMessageId,
      verdict: (beat.evaluation as { verdict?: string } | undefined)?.verdict,
      diagrams: beat.diagrams?.length,
    })),
  }));
  assert.deepEqual(structure("zh"), structure("en"));
  for (const recording of getDemoRecordings("en")) {
    assert.equal(containsCjk(JSON.stringify(recording)), false);
  }
});

test("Physics cards use the existing stored diagram protocol and stay valid after sentence append", () => {
  for (const locale of ["zh", "en"] as const) {
    const recording = getDemoRecordings(locale).find(item => item.id === "physics")!;
    const cardBeat = recording.beats.find(beat => beat.diagrams?.length)!;
    assert.equal(cardBeat.text, "", "The card is its own atomic reveal");
    assert.ok(validStoredDiagrams(cardBeat.diagrams, cardBeat.text));
    const withCard = transcript(recording).find(message => Array.isArray(message.diagrams) && message.diagrams.length)!;
    assert.ok(validStoredDiagrams(withCard.diagrams, withCard.text));
    const fragment = extractDiagram(restoreDiagramMarkers(withCard.text, withCard.diagrams)).find(item => item.kind === "diagram");
    assert.equal(fragment?.kind, "diagram");
    if (fragment?.kind !== "diagram") return;
    const result = validateSpec(fragment.json);
    assert.ok(result.ok, result.errors.join(", "));
    assert.equal(result.spec?.type, "force");
    if (result.spec?.type === "force") {
      const forces = result.spec.forces;
      assert.deepEqual(forces.map(force => force.name).sort(), ["F", "G", "N", "f"]);
      const pull = forces.find(force => force.name === "F")!;
      const friction = forces.find(force => force.name === "f")!;
      const normal = forces.find(force => force.name === "N")!;
      const weight = forces.find(force => force.name === "G")!;
      assert.equal(pull.size, friction.size, "Constant horizontal speed requires balanced horizontal forces");
      assert.equal(Math.abs(pull.angleDeg - friction.angleDeg), 180);
      assert.equal(normal.size, weight.size, "No vertical acceleration requires balanced vertical forces");
      assert.equal(Math.abs(normal.angleDeg - weight.angleDeg), 180);
      assert.equal(pull.angleDeg, result.spec.motion?.angleDeg, "The pulling force and displacement have the same direction");
    }
    assert.equal(/https?:\/\/|<script|<svg/i.test(fragment.json), false);
  }
});

test("The final answer originates with the student in all three teaching recordings", () => {
  const finalAnswers = { math: /x\s*=\s*3/, physics: /30\\,\\mathrm\{J\}/, chemistry: /2Mg \+ O2 -> 2MgO/ };
  for (const locale of ["zh", "en"] as const) {
    for (const recording of getDemoRecordings(locale)) {
      const answer = finalAnswers[recording.id];
      const messages = transcript(recording);
      assert.ok(messages.some(message => message.role === "user" && answer.test(message.text)), "Student must calculate the actual result");
      assert.ok(messages.filter(message => message.role === "assistant").every(message => !answer.test(message.text)), "The teacher must leave the final result for the student");
    }
  }
});

test("A consumer cannot mutate a later fixture projection through beats or diagram objects", () => {
  const before = JSON.stringify(getDemoRecordings("en"));
  const first = getDemoRecordings("en");
  first[0].beats[0].text = "changed";
  const force = first[1].beats.find(beat => beat.diagrams?.length)!.diagrams![0] as StoredDiagram;
  force.spec!.title = "changed";
  assert.equal(JSON.stringify(getDemoRecordings("en")), before);
});
