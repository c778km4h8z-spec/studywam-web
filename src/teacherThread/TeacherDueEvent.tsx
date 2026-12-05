import { teacherReviewCopy } from "../copy/teacherReview.ts";

/** 对话末尾一行居中小字：今天有 N 项该复习了 · 开始复习。页面自己画，不调用模型。 */
export default function TeacherDueEvent({ count, onStart }: { count: number; onStart: () => void }) {
  return (
    <p className="teacher-event-row teacher-due-event">
      <span>{teacherReviewCopy.due(count)}</span>
      <span aria-hidden="true"> · </span>
      <button type="button" className="teacher-event-link" onClick={onStart}>{teacherReviewCopy.start}</button>
    </p>
  );
}
