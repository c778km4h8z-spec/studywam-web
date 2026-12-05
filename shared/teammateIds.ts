/** Bounded, explicitly simulated AI classmates; never an assessment of the learner.
 * Every teammate is created by the learner and gets a `mate-` id from shared/teammateRoster.ts. A leaf module: no imports. */
export type TeammateId = `mate-${string}`;
export const MATE_ID_PATTERN = /^mate-[0-9a-f]{8}$/;
export const isTeammateId = (value: unknown): value is TeammateId => typeof value === "string" && MATE_ID_PATTERN.test(value);
/** At most this many teammates in a roster. */
export const TEAMMATE_ROSTER_MAX = 5;
/** How quickly a teammate learns, like real classmates differ: a top student, an average one, or one who struggles.
 * Drawn at random when the teammate is created and editable afterwards; it only sets where its simulated level starts. */
export const TEAMMATE_APTITUDES = ["top", "middle", "struggling"] as const;
export type TeammateAptitude = typeof TEAMMATE_APTITUDES[number];
export const isTeammateAptitude = (value: unknown): value is TeammateAptitude => TEAMMATE_APTITUDES.includes(value as TeammateAptitude);
/** A teammate is a boy or a girl classmate: it shapes tone and style, never ability (that is the aptitude). */
export const TEAMMATE_GENDERS = ["male", "female"] as const;
export type TeammateGender = typeof TEAMMATE_GENDERS[number];
export const isTeammateGender = (value: unknown): value is TeammateGender => TEAMMATE_GENDERS.includes(value as TeammateGender);
