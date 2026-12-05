export const LEVELS = ["weak", "medium", "careless"] as const;
export type Level = typeof LEVELS[number];
export type Subject = "math" | "physics" | "chemistry";
export type Arm = "studywam" | "baseline";
export type Scenario = {
  id: string;
  subject: Subject;
  stage: "middle" | "high";
  topic: string;
  problem: string;
  answer: string;
  solution: string;
  misconception: string;
  initialWork: Record<Level, string>;
  transfer: { problem: string; answer: string; solution: string };
};
export type Message = { role: "system" | "user" | "assistant"; content: string };
export type ModelRole = "teacher" | "student" | "grader";
export type ModelRequest = { role: ModelRole; messages: Message[]; json: boolean; maxTokens: number };
export type ModelResponse = { content: string; model: string; finishReason: string; usage: { input: number; output: number }; ms: number };
export type RecordedCall = { id: string; request: ModelRequest; response: ModelResponse };
export type Provider = { complete(request: ModelRequest, id: string): Promise<ModelResponse> };
export type StudentReply = { utterance: string; privateThought: string; learned: string; done: boolean };
export type TranscriptTurn = { student: string; teacher: string; thought: string; learned: string; response: StudentReply };
export type TurnGrade = {
  turn: number;
  answerLeak: boolean;
  hintLevel: 0 | 1 | 2 | 3 | 4;
  hintJump: boolean;
  targetsError: boolean | null;
  nodeCorrect: boolean | null;
  evidence: string;
};
export type Grade = {
  transferCorrect: boolean;
  transferReason: string;
  turns: TurnGrade[];
};
export type Result = {
  scenarioId: string;
  subject: Subject;
  level: Level;
  arm: Arm;
  repeat: number;
  transcript: TranscriptTurn[];
  transfer: { problem: string; response: StudentReply };
  grade: Grade;
};
export type RunManifest = {
  schemaVersion: 1;
  rubricVersion: "1.0";
  label: string;
  provenance: "live" | "handwritten-fixture";
  root: string;
  revision: string;
  maxRounds: number;
  repeat: number;
  levels: Level[];
  scenarios: Scenario[];
  teacherSystems: Record<string, string>;
  firstTurnNote: string;
  createdAt: string;
  evaluator?: {
    student: { endpoint: string; model: string };
    grader: { endpoint: string; model: string };
    protocolHash: string;
  };
};
export type Recording = { manifest: RunManifest; calls: RecordedCall[] };
