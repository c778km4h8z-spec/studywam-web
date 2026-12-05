/** A teammate's face, generated from its id so it is the same on every device and needs no stored data, unless the learner
 * picked one (stored as `look` on the roster member, validated here).
 * The learning level never changes how a teammate looks. The teacher has one fixed, recognisable look. */
export type MateLook = { face: number; hair: number; eyes: number; mouth: number; extra: number };
export const MATE_LOOK_CHOICES = Object.freeze({ face: 3, hair: 7, eyes: 3, mouth: 3, extra: 6 });
/** Hair styles by gender (indices into the drawn styles): boys crop / spiky / side part / curly, girls bob / bun / long / curly. */
export const HAIR_BY_GENDER = Object.freeze({ male: [0, 3, 5, 4], female: [1, 2, 6, 4] } as const);
export const TEACHER_LOOK: MateLook = Object.freeze({ face: 0, hair: 5, eyes: 0, mouth: 0, extra: 1 });

/** FNV-1a, so similar ids still look different. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) { value ^= text.charCodeAt(at); value = Math.imul(value, 0x01000193) >>> 0; }
  return value >>> 0;
}

export function mateLook(seed: string, gender: "male" | "female" = "male"): MateLook {
  if (seed === "teacher") return TEACHER_LOOK;
  let rest = hash(seed);
  const pick = (count: number) => { const value = rest % count; rest = Math.floor(rest / count); return value; };
  const hair = HAIR_BY_GENDER[gender];
  return { face: pick(MATE_LOOK_CHOICES.face), hair: hair[pick(hair.length)], eyes: pick(MATE_LOOK_CHOICES.eyes), mouth: pick(MATE_LOOK_CHOICES.mouth), extra: pick(MATE_LOOK_CHOICES.extra) };
}

export type MateLookPart = keyof MateLook;
export const MATE_LOOK_PARTS: readonly MateLookPart[] = Object.freeze(["face", "hair", "eyes", "mouth", "extra"] as const);

const inRange = (value: unknown, count: number) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < count;

/** A stored look is usable only when it has exactly the five parts, each an in-range integer, and the hair is one this gender draws. */
export function validMateLook(value: unknown, gender: "male" | "female"): value is MateLook {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const look = value as Record<string, unknown>;
  return Object.keys(look).length === MATE_LOOK_PARTS.length && MATE_LOOK_PARTS.every(part => inRange(look[part], MATE_LOOK_CHOICES[part]))
    && (HAIR_BY_GENDER[gender] as readonly number[]).includes(look.hair as number);
}

/** The look to draw: the stored one when valid; a stored hair that does not belong to this gender is replaced with the
 * generated one for that gender; no (or an unusable) stored look means the one generated from the id. */
export function resolveMateLook(id: string, gender: "male" | "female", stored?: unknown): MateLook {
  if (id === "teacher") return TEACHER_LOOK;
  const generated = mateLook(id, gender);
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return generated;
  if (validMateLook(stored, gender)) return { ...stored };
  const wrongHair = { ...(stored as MateLook), hair: generated.hair };
  return validMateLook(wrongHair, gender) ? wrongHair : generated;
}

/** Moves one part to the previous / next choice, wrapping round; hair cycles through this gender's styles only. */
export function stepMateLook(look: MateLook, part: MateLookPart, delta: 1 | -1, gender: "male" | "female"): MateLook {
  const options: readonly number[] = part === "hair" ? HAIR_BY_GENDER[gender] : Array.from({ length: MATE_LOOK_CHOICES[part] }, (_, n) => n);
  const at = Math.max(0, options.indexOf(look[part]));
  return { ...look, [part]: options[(at + delta + options.length) % options.length] };
}

/** The looks the learner picked, by teammate id. Kept apart from the roster (own local key, own cloud document) so a roster
 * stays byte-for-byte what older app versions can read. */
export type MateLooks = Record<string, MateLook>;
const MATE_KEY = /^mate-[0-9a-f]{8}$/;
const fitsEither = (look: unknown) => validMateLook(look, "male") || validMateLook(look, "female");
/** Every key a teammate id and every value a legal look for some gender (the gender is on the roster, not here). */
export function validMateLooks(value: unknown): value is MateLooks {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 5 && entries.every(([id, look]) => MATE_KEY.test(id) && fitsEither(look));
}
/** Only the usable entries that belong to a current teammate. */
export function cleanMateLooks(value: unknown, memberIds: readonly string[]): MateLooks {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(raw).filter(([id, look]) => memberIds.includes(id) && MATE_KEY.test(id) && fitsEither(look))) as MateLooks;
}

/** A random look for a gender, for the "random" button. */
export function randomMateLook(gender: "male" | "female", random: () => number = () => crypto.getRandomValues(new Uint8Array(1))[0]): MateLook {
  const pick = (count: number) => random() % count;
  const hair = HAIR_BY_GENDER[gender];
  return { face: pick(MATE_LOOK_CHOICES.face), hair: hair[pick(hair.length)], eyes: pick(MATE_LOOK_CHOICES.eyes), mouth: pick(MATE_LOOK_CHOICES.mouth), extra: pick(MATE_LOOK_CHOICES.extra) };
}
