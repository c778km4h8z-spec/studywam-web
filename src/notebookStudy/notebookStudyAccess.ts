type NotebookAccess = { enabled: boolean; writable: boolean };
type EntitlementLike = { notebookStudyAccess?: unknown };

/** The account cache deliberately does not persist F11 admission. Wait for its fresh read. */
export function notebookStudyAdmissionPending(tab: unknown, uiEnabled: boolean, value: unknown): boolean {
  const candidate = value && typeof value === "object" ? value : {};
  return tab === "notebooks" && uiEnabled && !Object.hasOwn(candidate, "notebookStudyAccess");
}

/** A broad site-free feature map is never an F11 admission decision. */
export function notebookStudyAccess(value: EntitlementLike | null | undefined): NotebookAccess {
  const access = value?.notebookStudyAccess;
  if (!access || typeof access !== "object" || Array.isArray(access)) return { enabled: false, writable: false };
  const result = access as Record<string, unknown>;
  return { enabled: result.enabled === true, writable: result.enabled === true && result.writable === true };
}

/** Usage settlement lacks feature admission; an explicit check-usage read owns revocation. */
export function notebookAccessAfterUsage(result: Record<string, unknown>, previous: EntitlementLike | null | undefined): unknown {
  if (Object.hasOwn(result, "notebookStudyAccess")) return result.notebookStudyAccess;
  const access = notebookStudyAccess(previous);
  const features = result.features as Record<string, unknown> | null | undefined;
  return access.enabled && features?.notebookStudy === false
    ? { enabled: true, writable: false } : previous?.notebookStudyAccess;
}
