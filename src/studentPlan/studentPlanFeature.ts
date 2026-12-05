/// <reference types="vite/client" />
import { studentPlanClientEnabled } from "../../shared/runtimeFlags.ts";
export const STUDENT_PLAN_ENABLED = studentPlanClientEnabled(import.meta.env ?? {});
