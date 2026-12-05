import type { ForceSpec } from "../../shared/diagramSpec.ts";
import { copyFor, type Locale } from "../../shared/i18n.ts";
import { demoRecordingCopy } from "../copy/demo.ts";
import { getLocale } from "../i18n/locale.ts";
import type { NodeEvaluation } from "../ui/nodeEvidence.ts";
import type { DemoBeat, DemoRecording, DemoSubject } from "./types.ts";

const messageId = (subject: DemoSubject, index: number) => `msg-1791849600000-demo-${subject}-${index}`;

function beat(subject: DemoSubject, index: number, role: DemoBeat["role"], text: string, extra: Partial<DemoBeat> = {}): DemoBeat {
  return { messageId: messageId(subject, index), role, text, ...extra };
}

function evaluation(subject: DemoSubject, target: number, stuckPoint?: string): NodeEvaluation {
  return {
    schemaVersion: 1,
    source: "ai",
    targetMessageId: messageId(subject, target),
    verdict: stuckPoint ? "stuck" : "got_it",
    ...(stuckPoint ? { stuckPoint, slipKind: "misconception" as const } : {}),
  };
}

/** Pure fixture projection: no requests, timers, storage or generated learning records. */
export function getDemoRecordings(locale: Locale): readonly DemoRecording[] {
  const copy = copyFor(demoRecordingCopy, locale);
  const math = copy.math.lines;
  const physics = copy.physics.lines;
  const chemistry = copy.chemistry.lines;
  const force: ForceSpec = {
    schemaVersion: 1,
    type: "force",
    title: copy.physics.diagram.title,
    alt: copy.physics.diagram.alt,
    body: { shape: "block", label: copy.physics.diagram.body },
    surface: { kind: "floor" },
    forces: [
      { name: "F", angleDeg: 0, size: "medium", at: "center", role: "given", note: copy.physics.diagram.forceNote },
      { name: "f", angleDeg: 180, size: "medium", at: "contact", role: "given", note: copy.physics.diagram.frictionNote },
      { name: "G", angleDeg: -90, size: "large", at: "center", role: "given", note: copy.physics.diagram.weightNote },
      { name: "N", angleDeg: 90, size: "large", at: "contact", role: "given", note: copy.physics.diagram.normalNote },
    ],
    motion: { angleDeg: 0, label: copy.physics.diagram.motion },
  };

  return [
    {
      id: "math", subject: copy.math.subject, grade: copy.math.grade, title: copy.math.title, problem: copy.math.problem,
      beats: [
        beat("math", 0, "user", copy.math.problem),
        beat("math", 1, "assistant", math[0]),
        beat("math", 2, "user", math[1]),
        beat("math", 3, "assistant", math[2], { evaluation: evaluation("math", 2, copy.math.stuckPoint) }),
        beat("math", 3, "assistant", math[3]),
        beat("math", 4, "user", math[4]),
        beat("math", 5, "assistant", math[5], { evaluation: evaluation("math", 4) }),
        beat("math", 5, "assistant", math[6]),
        beat("math", 6, "user", math[7]),
        beat("math", 7, "assistant", math[8], { evaluation: evaluation("math", 6) }),
        beat("math", 7, "assistant", math[9]),
        beat("math", 8, "user", math[10]),
        beat("math", 9, "assistant", math[11], { evaluation: evaluation("math", 8) }),
        beat("math", 10, "user", math[12]),
        beat("math", 11, "assistant", math[13], { evaluation: evaluation("math", 10) }),
      ],
    },
    {
      id: "physics", subject: copy.physics.subject, grade: copy.physics.grade, title: copy.physics.title, problem: copy.physics.problem,
      beats: [
        beat("physics", 0, "user", copy.physics.problem),
        beat("physics", 1, "assistant", physics[0]),
        beat("physics", 2, "user", physics[1]),
        beat("physics", 3, "assistant", physics[2], { evaluation: evaluation("physics", 2, copy.physics.stuckPoint) }),
        beat("physics", 4, "user", physics[3]),
        beat("physics", 5, "assistant", physics[4], { evaluation: evaluation("physics", 4) }),
        beat("physics", 5, "assistant", physics[5]),
        beat("physics", 5, "assistant", "", { diagrams: [{ at: 0, spec: force }] }),
        beat("physics", 6, "user", physics[6]),
        beat("physics", 7, "assistant", physics[7], { evaluation: evaluation("physics", 6) }),
        beat("physics", 7, "assistant", physics[8]),
        beat("physics", 8, "user", physics[9]),
        beat("physics", 9, "assistant", physics[10], { evaluation: evaluation("physics", 8) }),
        beat("physics", 10, "user", physics[11]),
        beat("physics", 11, "assistant", physics[12], { evaluation: evaluation("physics", 10) }),
      ],
    },
    {
      id: "chemistry", subject: copy.chemistry.subject, grade: copy.chemistry.grade, title: copy.chemistry.title, problem: copy.chemistry.problem,
      beats: [
        beat("chemistry", 0, "user", copy.chemistry.problem),
        beat("chemistry", 1, "assistant", chemistry[0]),
        beat("chemistry", 2, "user", chemistry[1]),
        beat("chemistry", 3, "assistant", chemistry[2], { evaluation: evaluation("chemistry", 2, copy.chemistry.stuckPoint) }),
        beat("chemistry", 3, "assistant", chemistry[3]),
        beat("chemistry", 4, "user", chemistry[4]),
        beat("chemistry", 5, "assistant", chemistry[5], { evaluation: evaluation("chemistry", 4) }),
        beat("chemistry", 5, "assistant", chemistry[6]),
        beat("chemistry", 6, "user", chemistry[7]),
        beat("chemistry", 7, "assistant", chemistry[8], { evaluation: evaluation("chemistry", 6) }),
        beat("chemistry", 7, "assistant", chemistry[9]),
        beat("chemistry", 8, "user", chemistry[10]),
        beat("chemistry", 8, "user", chemistry[11]),
        beat("chemistry", 9, "assistant", chemistry[12], { evaluation: evaluation("chemistry", 8) }),
        beat("chemistry", 9, "assistant", chemistry[13]),
      ],
    },
  ];
}

export const demoRecordings = getDemoRecordings(getLocale());
