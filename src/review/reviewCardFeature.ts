import { reviewCardsEnabled } from "../../shared/runtimeFlags.ts";
export const reviewCardExperienceEnabled = reviewCardsEnabled(import.meta.env);
