import { teacherReviewCopy } from "../copy/teacherReview.ts";
import TeacherByline from "./TeacherByline.tsx";
import "./teacherDueReview.css";

/** A teacher line on the blank teacher page. The count is the same number as the sidebar review badge. */
export default function TeacherDueReviewPrompt({ count, onStart }: { count: number; onStart: () => void }) {
  return (
    <section className="msc-teacher-due">
      <TeacherByline size="small" />
      <p>{teacherReviewCopy.due(count)}</p>
      <button type="button" className="msc-btn msc-btn-secondary msc-btn-sm" onClick={onStart}>
        {teacherReviewCopy.start}
      </button>
    </section>
  );
}
