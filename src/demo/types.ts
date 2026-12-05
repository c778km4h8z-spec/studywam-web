export type DemoSubject = "math" | "physics" | "chemistry";

/** One reveal step; consecutive steps may append to the same message. */
export type DemoBeat = {
  messageId: string;
  role: "user" | "assistant";
  text: string;
  evaluation?: unknown;
  diagrams?: unknown[];
};

export type DemoRecording = {
  id: DemoSubject;
  subject: string;
  grade: string;
  title: string;
  problem: string;
  beats: DemoBeat[];
};
