import type { DemoBeat, DemoRecording } from "./types.ts";

/** One complete sentence (or a complete diagram) per tick; no formula splitting. */
export const DEMO_BEAT_MS = 1600;

export type DemoReplayState = { visible: number; playing: boolean };
export type DemoReplayAction = "advance" | "next" | "toggle" | "restart" | "skip" | "reduce";

export function initialDemoReplay(reducedMotion = false): DemoReplayState {
  return { visible: 1, playing: !reducedMotion };
}

export function reduceDemoReplay(state: DemoReplayState, action: DemoReplayAction, total: number): DemoReplayState {
  if (action === "restart") return initialDemoReplay();
  if (action === "skip") return { visible: total, playing: false };
  if (action === "reduce") return { ...state, playing: false };
  if (action === "toggle") return state.visible >= total ? state : { ...state, playing: !state.playing };
  if (action === "advance" && !state.playing) return state;
  const visible = Math.min(total, state.visible + 1);
  return { visible, playing: action === "next" || visible >= total ? false : state.playing };
}

export type DemoMessage = {
  id: string; role: DemoBeat["role"]; displayText: string;
  evaluation?: unknown; diagrams?: unknown[];
};

/** A fresh in-memory projection; recorded fixtures are never mutated or persisted. */
export function demoMessages(recording: DemoRecording, visible: number): DemoMessage[] {
  const messages: DemoMessage[] = [];
  for (const beat of recording.beats.slice(0, visible)) {
    let message = messages.at(-1);
    if (!message || message.id !== beat.messageId) {
      message = { id: beat.messageId, role: beat.role, displayText: "" };
      messages.push(message);
    }
    const separator = message.displayText && beat.text ? "\n\n" : "";
    const offset = message.displayText.length + separator.length;
    message.displayText += separator + beat.text;
    if (beat.evaluation) message.evaluation = beat.evaluation;
    if (beat.diagrams) message.diagrams = [...(message.diagrams ?? []), ...beat.diagrams.map(value => {
      if (!value || typeof value !== "object") return value;
      const diagram = value as Record<string, unknown>;
      return { ...diagram, at: offset + (typeof diagram.at === "number" ? diagram.at : 0) };
    })];
  }
  return messages;
}
