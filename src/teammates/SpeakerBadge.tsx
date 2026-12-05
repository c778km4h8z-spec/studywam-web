import { resolveMateLook, type MateLook } from "./mateLook.ts";
import { storedLookFor } from "./storedLooks.ts";
import type { TeammateGender } from "../../shared/teammateIds.ts";
import { memberGender } from "../../shared/teammateRoster.ts";
import "./speaker.css";

// Hand-drawn parts on a 40×40 grid: ink strokes, hair in the speaker's colour, the face on paper.
const FACES = [
  "M20 8C28 8 32 14 32 21C32 29 27 34 20 34C13 34 8 29 8 21C8 14 12 8 20 8Z",
  "M11.5 10.5Q20 8 28.5 10.5Q32 21 29 31Q20 34.5 11 31Q8 21 11.5 10.5Z",
  "M20 7C27 7 31 13 31 21C31 30 26 35 20 35C14 35 9 30 9 21C9 13 13 7 20 7Z",
];
const HAIR = [
  <path key="crop" d="M8.5 19C8 10 14 6.5 20 6.5C26 6.5 32 10 31.5 19C28 14 24 12.5 20 13C16 12.5 12 14 8.5 19Z" />,
  <path key="bob" d="M7.5 25C6 11 13 6 20 6C27 6 34 11 32.5 25L29.5 25C30 17 27 13 20 13.5C13 13 10 17 10.5 25Z" />,
  <g key="bun"><circle cx="20" cy="5" r="3.6" /><path d="M8.5 19C8 10 14 7 20 7C26 7 32 10 31.5 19C28 14 24 12.5 20 13C16 12.5 12 14 8.5 19Z" /></g>,
  <path key="spiky" d="M8.5 18L10.5 9L14 13L17 6L20 12L23 5.5L26 12.5L29.5 8.5L31.5 18C27 14 13 14 8.5 18Z" />,
  <g key="curly"><circle cx="11" cy="13.5" r="4" /><circle cx="16" cy="9.5" r="4.4" /><circle cx="22" cy="9" r="4.4" /><circle cx="27.5" cy="12" r="4" /><circle cx="30.5" cy="16.5" r="2.8" /><circle cx="9.3" cy="17.5" r="2.8" /></g>,
  <path key="part" d="M8.5 20C7.5 10 14 6 21 6.5C28 7 32.5 12 31.5 20C29 15 26 13.5 22 13.5C19 16 14 17.5 8.5 20Z" />,
  <path key="long" d="M7.2 31C5 12 12.5 5.8 20 5.8C27.5 5.8 35 12 32.8 31L29.6 31C30.2 20 27 13.5 20 13.5C13 13.5 9.8 20 10.4 31Z" />,
];
const EYES = [
  <g key="dots" className="msc-mate-ink-fill"><circle cx="15.5" cy="21.5" r="1.4" /><circle cx="24.5" cy="21.5" r="1.4" /></g>,
  <g key="happy"><path d="M13.6 22Q15.5 19.8 17.4 22" /><path d="M22.6 22Q24.5 19.8 26.4 22" /></g>,
  <g key="calm"><path d="M14 21.6H17" /><path d="M23 21.6H26" /></g>,
];
const MOUTHS = [
  <path key="smile" d="M16.5 27Q20 30.2 23.5 27" />,
  <circle key="o" cx="20" cy="27.6" r="1.5" />,
  <path key="smirk" d="M17.2 27.9Q20.8 29.2 23.6 26.8" />,
];
const EXTRAS = [
  null,
  <g key="glasses"><circle cx="15.5" cy="21.5" r="3.3" /><circle cx="24.5" cy="21.5" r="3.3" /><path d="M18.8 21.3H21.2" /></g>,
  <g key="pencil"><path className="msc-mate-hair-stroke" d="M30.2 12.5L34.6 24" /><path d="M34.6 24L35.2 26" /></g>,
  <g key="headphones"><path d="M7.2 22C6.5 9.5 33.5 9.5 32.8 22" /><rect className="msc-mate-hair-fill" x="5.2" y="19.5" width="3.4" height="6.5" rx="1.5" /><rect className="msc-mate-hair-fill" x="31.4" y="19.5" width="3.4" height="6.5" rx="1.5" /></g>,
  <g key="blush" className="msc-mate-blush"><ellipse cx="12.8" cy="25.2" rx="2" ry="1.2" /><ellipse cx="27.2" cy="25.2" rx="2" ry="1.2" /></g>,
  <path key="star" className="msc-mate-hair-fill" d="M31 4.5L32.2 7.3L35.2 7.6L32.9 9.6L33.6 12.5L31 11L28.4 12.5L29.1 9.6L26.8 7.6L29.8 7.3Z" />,
];

/** The teacher's shirt collar: with the glasses and neat parted hair it reads as the teacher at a glance. */
const TEACHER = <path key="teacher" d="M13.5 33.5L20 37.5L26.5 33.5" />;

export function MateFace({ look, teacher }: { look: MateLook; teacher?: boolean }) {
  return <svg className="msc-mate-face" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
    <path className="msc-mate-skin" d={FACES[look.face]} />
    <g className="msc-mate-hair-fill">{HAIR[look.hair]}</g>
    {EYES[look.eyes]}{MOUTHS[look.mouth]}{EXTRAS[look.extra]}{teacher ? TEACHER : null}
  </svg>;
}

/** Decorative avatar; the speaker's full name is always shown beside it. `id` picks the face (the teacher's is fixed);
 * the colour comes from the surrounding [data-speaker] / [data-speaker-slot]. */
export default function SpeakerBadge({ id, name, gender, state, look }: { id?: string; name: string; gender?: TeammateGender; state?: "speaking"; look?: MateLook }) {
  const seed = id || name;
  // `look` overrides (the editor's preview of an unsaved pick); otherwise the learner's stored look, else the generated one.
  return <span className="msc-speaker-badge msc-mate-avatar" data-state={state} aria-hidden="true">
    <MateFace look={resolveMateLook(seed, gender || memberGender({ id: seed }), look ?? storedLookFor(seed))} teacher={seed === "teacher"} />
  </span>;
}
