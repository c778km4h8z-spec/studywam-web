/// <reference types="vite/client" />
import { annotationMarksClientEnabled } from "../../shared/runtimeFlags.ts";

/** D1-3：学生作业纸上的批改（边讲边画）。关着时页面与原来完全一样，只是老师回复里的批改代码块不会露出来。 */
export const ANNOTATION_MARKS_ENABLED = annotationMarksClientEnabled(import.meta.env ?? {});
