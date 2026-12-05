export type GiftBlocker =
  | { kind: "study"; state: "reserved" | "provider_started" | "provider_completed"; count: number; needsHelp: boolean }
  | { kind: "order"; orderId: string; state: "created" | "pending_review" | "approved" | "code_issued" };

export type GiftStatus = {
  status: "eligible" | "ineligible" | "busy" | "unavailable" | "active" | "claimed";
  endsAt?: string;
  queued?: { planKey: string; startsAt: string; endsAt: string; source: string }[];
  blockers?: GiftBlocker[];
};
