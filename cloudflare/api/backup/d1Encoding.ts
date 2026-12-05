/**
 * Value encodings that keep the D1 study domain equivalent to Postgres
 * (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md section 4, first two items).
 *
 * Timestamps: Postgres timestamptz keeps microseconds; JS Date keeps milliseconds. D1 stores one fixed-width
 * UTC form, `YYYY-MM-DDTHH:MM:SS.ffffffZ`, so equal instants are equal strings and string order is time order.
 *
 * JSON: jsonb is not text. `postgresJsonbText` reproduces the text Postgres prints for a jsonb value
 * (keys ordered by byte length then bytes, ", " and ": " separators, plain numbers) so the 100 KiB limit,
 * defined as octet_length(payload::text), is measured the same way. `canonicalJson` is the compact form D1 stores:
 * the same key order, so reading a payload back gives the same object order as Postgres does.
 */

export class D1EncodingError extends Error {
  reason: string;
  constructor(reason: string, message = reason) {
    super(message);
    this.reason = reason;
  }
}

const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** Microseconds since the epoch, exact, for any ISO-8601 or Postgres timestamptz text. */
export function timestampMicros(value: string): bigint {
  const match = typeof value === "string" ? TIMESTAMP_PATTERN.exec(value.trim()) : null;
  if (!match) throw new D1EncodingError("invalid_timestamp");
  const [, year, month, day, hour, minute, second, fraction = "", zone] = match;
  const seconds = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  const check = new Date(seconds);
  if (!Number.isFinite(seconds) || check.getUTCFullYear() !== Number(year) || check.getUTCDate() !== Number(day) || check.getUTCHours() !== Number(hour)
    || check.getUTCMinutes() !== Number(minute) || check.getUTCSeconds() !== Number(second)) {
    throw new D1EncodingError("invalid_timestamp");
  }
  // Postgres reads the fraction as a double and rounds it with rint() (ties to even); do the same.
  const scaled = Number(`0.${fraction || "0"}`) * 1e6;
  const floor = Math.floor(scaled);
  const rounded = scaled - floor === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
  const micros = BigInt(rounded);
  let offsetMinutes = 0;
  if (zone.toUpperCase() !== "Z") {
    const sign = zone[0] === "-" ? -1 : 1;
    const parts = zone.slice(1).replace(":", "");
    offsetMinutes = sign * (Number(parts.slice(0, 2)) * 60 + Number(parts.slice(2, 4) || "0"));
  }
  return BigInt(seconds) * 1000n + micros - BigInt(offsetMinutes) * 60_000_000n;
}

/** The single D1 form of a timestamp. Years outside 0001-9999 are refused: fixed width keeps string order. */
export function formatMicros(micros: bigint): string {
  const millis = micros / 1000n - (micros % 1000n < 0n ? 1n : 0n);
  const rest = micros - millis * 1000n;
  const date = new Date(Number(millis));
  const year = date.getUTCFullYear();
  if (!Number.isFinite(date.getTime()) || year < 1 || year > 9999) throw new D1EncodingError("invalid_timestamp");
  return `${date.toISOString().slice(0, 23)}${rest.toString().padStart(3, "0")}Z`;
}

export function canonicalTimestamp(value: string): string {
  return formatMicros(timestampMicros(value));
}

export function canonicalTimestampOrNull(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : canonicalTimestamp(value);
}

const encoder = new TextEncoder();
const utf8Length = (text: string) => encoder.encode(text).byteLength;

function compareKeys(left: string, right: string) {
  // jsonb orders object keys by byte length first, then bytewise.
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Postgres numeric output for a JSON number: never exponent notation. */
function postgresNumber(value: number): string {
  const text = String(value === 0 ? 0 : value);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, lead, tail = "", exponentText] = match;
  const digits = lead + tail;
  const exponent = Number(exponentText);
  const point = 1 + exponent;
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function jsonString(text: string) {
  // Postgres jsonb rejects NUL and lone surrogates; reject them too instead of storing what Postgres could not.
  if (text.includes("\u0000") || /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)) {
    throw new D1EncodingError("invalid_json_text");
  }
  return JSON.stringify(text);
}

function encode(value: unknown, spaced: boolean): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new D1EncodingError("invalid_json_number");
    return spaced ? postgresNumber(value) : JSON.stringify(value);
  }
  if (typeof value === "string") return jsonString(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => encode(item === undefined ? null : item, spaced)).join(spaced ? ", " : ",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined && typeof item !== "function")
      .sort(([left], [right]) => compareKeys(left, right));
    return `{${entries.map(([key, item]) => `${jsonString(key)}${spaced ? ": " : ":"}${encode(item, spaced)}`).join(spaced ? ", " : ",")}}`;
  }
  throw new D1EncodingError("invalid_json_value");
}

/** The text Postgres prints for this value as jsonb (`payload::text`). */
export function postgresJsonbText(value: unknown): string {
  return encode(value, true);
}

/** octet_length(payload::text): what the study_records 100 KiB limit measures. */
export function postgresJsonbBytes(value: unknown): number {
  return utf8Length(postgresJsonbText(value));
}

/** Compact JSON in jsonb key order: what D1 stores, and what copy/verify scripts hash on both sides. */
export function canonicalJson(value: unknown): string {
  return encode(value, false);
}
