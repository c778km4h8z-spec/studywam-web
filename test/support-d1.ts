import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { D1DatabaseLike, D1PreparedStatementLike } from "../cloudflare/api/types.ts";

type Result<T> = { results: T[]; meta: { changes: number } };

/** A D1 look-alike over node:sqlite: prepare().bind().all()/first()/run() and batch() (one transaction). */
export function createTestD1(sqliteDb = new DatabaseSync(":memory:")): D1DatabaseLike & { sqlite: DatabaseSync; statements: string[] } {
  sqliteDb.exec("PRAGMA foreign_keys = ON");
  const statements: string[] = [];
  const execute = <T>(statement: StatementSync, values: unknown[]): Result<T> => {
    if (statement.columns().length > 0) {
      const results = statement.all(...(values as never[])) as T[];
      return { results, meta: { changes: 0 } };
    }
    const info = statement.run(...(values as never[]));
    return { results: [], meta: { changes: Number(info.changes) } };
  };
  const makeStatement = (sql: string, values: unknown[] = []): D1PreparedStatementLike & { sql: string; values: unknown[] } => ({
    sql, values,
    bind: (...next) => makeStatement(sql, next.map((value) => (value === undefined ? null : value))),
    async all<T>() { statements.push(sql); return execute<T>(sqliteDb.prepare(sql), values); },
    async first<T>() { statements.push(sql); return (execute<T>(sqliteDb.prepare(sql), values).results[0] as T | undefined) ?? null; },
    async run() { statements.push(sql); return { meta: execute(sqliteDb.prepare(sql), values).meta }; },
  });
  return {
    sqlite: sqliteDb, statements,
    prepare: (sql) => makeStatement(sql),
    async batch<T>(list: D1PreparedStatementLike[]) {
      sqliteDb.exec("BEGIN");
      try {
        const out: Result<T>[] = [];
        for (const item of list as Array<ReturnType<typeof makeStatement>>) {
          statements.push(item.sql);
          out.push(execute<T>(sqliteDb.prepare(item.sql), item.values));
        }
        sqliteDb.exec("COMMIT");
        return out;
      } catch (error) {
        sqliteDb.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
