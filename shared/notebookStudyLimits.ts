/** Conservative character bounds match the existing input-token reservation estimate. */
export const NOTEBOOK_STUDY_LIMITS = Object.freeze({
  l1Tokens: 4_000,
  l2Tokens: 12_000,
  inlineMaterialTokens: 30_000,
  maxPagesPerRead: 10,
  maxPagesPerTurn: 30,
  maxPdfPages: 300,
  maxFileBytes: 50 * 1024 * 1024,
  maxMaterialsPerBook: 20,
  maxAccountBytes: 2 * 1024 * 1024 * 1024,
  maxPageTextChars: 30_000,
  maxPagesPayloadBytes: 9 * 1024 * 1024,
  maxScanImageBytes: 900 * 1024,
  materialRetentionDays: 90,
  materialUploadDeadlineMs: 5 * 60_000,
  materialUploadAbortDeadlineMs: 250,
  materialDeleteDeadlineMs: 60_000,
});

export function estimateNotebookTextTokens(text: string): number {
  return text.length;
}
