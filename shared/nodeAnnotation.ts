/** Student corrections stay separate from the teacher's original evaluation. */
export type NodeAnnotation = {
  schemaVersion: 1;
  source: "student";
  targetMessageId: string;
  targetRevision?: string;
  state: "open" | "got_it" | "stuck";
  comment: string;
  updatedAt: string;
};

export type NodeAnnotationEdit = Pick<NodeAnnotation, "state" | "comment">;

export function validNodeAnnotation(value: unknown, target: { id?: unknown; role?: unknown; revision?: unknown }): NodeAnnotation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (target.role !== "user" || typeof target.id !== "string" || !/^msg-\d+-[^\s]+$/.test(target.id)) return null;
  if (v.schemaVersion !== 1 || v.source !== "student" || v.targetMessageId !== target.id) return null;
  if (v.state !== "open" && v.state !== "got_it" && v.state !== "stuck") return null;
  if (typeof v.comment !== "string" || v.comment.length > 240) return null;
  if (typeof v.updatedAt !== "string" || !Number.isFinite(Date.parse(v.updatedAt))) return null;
  if (v.targetRevision !== target.revision) return null;
  if (Object.keys(v).some(key => !["schemaVersion", "source", "targetMessageId", "targetRevision", "state", "comment", "updatedAt"].includes(key))) return null;
  return v as NodeAnnotation;
}
