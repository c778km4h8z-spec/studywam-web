import type { MemoryEvidence } from "./learningMemory.ts";
export type LearningProposal = { id: string; content: string; reason: string; evidence: MemoryEvidence[]; createdAt: string };
export type FreeModelUsageDay = { day: string; requests: number; failures: number; rate_limited: number };
