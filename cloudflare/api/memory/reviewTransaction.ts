import type { D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";

/** Attach a durable operation checkpoint to the SAME D1 transaction as a domain write.
 * Reads stay ordinary reads. Any lost lease aborts the whole batch, including the domain write.
 * Stores still perform their normal validation, limits, account fences and tombstone checks.
 */
export function guardedReviewDatabase(db: D1DatabaseLike, before: () => D1PreparedStatementLike[], after: () => D1PreparedStatementLike[]): D1DatabaseLike {
  const rawStatements = new WeakMap<D1PreparedStatementLike, D1PreparedStatementLike>();
  const writes = new WeakMap<D1PreparedStatementLike, boolean>();
  const unwrap = (statement: D1PreparedStatementLike) => rawStatements.get(statement) || statement;
  const runBatch = async <T>(statements: D1PreparedStatementLike[]) => {
    const raw = statements.map(unwrap);
    if (!statements.some(statement => writes.get(statement))) return db.batch<T>(raw);
    const first = before();
    const results = await db.batch<T>([...first, ...raw, ...after()]);
    return results.slice(first.length, first.length + raw.length);
  };
  function wrap(raw: D1PreparedStatementLike, write: boolean): D1PreparedStatementLike {
    const statement: D1PreparedStatementLike = {
      bind: (...values) => wrap(raw.bind(...values), write),
      first: async <T>() => write ? (await runBatch<T>([statement]))[0]?.results[0] ?? null : raw.first<T>(),
      all: async <T>() => write ? (await runBatch<T>([statement]))[0]! : raw.all<T>(),
      run: async () => write ? (await runBatch([statement]))[0]! : raw.run(),
    };
    rawStatements.set(statement, raw); writes.set(statement, write);
    return statement;
  }
  return { prepare: sql => wrap(db.prepare(sql), /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)), batch: runBatch };
}
