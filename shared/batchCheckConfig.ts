// Shared by submission billing and the async worker so the reserved output
// budget always matches the provider request ceiling.
export const BATCH_CHECK_MAX_OUTPUT_TOKENS = 32_000;
export const BATCH_CHECK_REASONING_EFFORT = "medium" as const;
export const BATCH_CHECK_RETRY_ON_EMPTY = false;

// TypeSafe Jev 1.14 whole-page first pass. 1.13 is not used.
// p >= correct threshold → treated as correct; p < wrong ceiling → wrong;
// the band in between is uncertain and is not a second model call.
export const JEV_BATCH_CHECK_MODEL = "jev-preview";
export const JEV_BATCH_CHECK_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
export const JEV_BATCH_CHECK_MAX_QUESTIONS = 12;
export const JEV_BATCH_CHECK_CORRECT_THRESHOLD = 0.85;
export const JEV_BATCH_CHECK_WRONG_BELOW = 0.5;
export const JEV_BATCH_CHECK_EXISTS_THRESHOLD = 0.5;
export const JEV_BATCH_CHECK_TIMEOUT_MS = 20_000;
