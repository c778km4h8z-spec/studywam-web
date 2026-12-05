import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

class TemporaryPostgres extends PGlite {
  private readonly ownedDataDir: string;
  private closePromise: Promise<void> | null = null;

  constructor(ownedDataDir: string) {
    super(ownedDataDir);
    this.ownedDataDir = ownedDataDir;
  }

  override close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = this.closeAndRemoveDataDir();
    }
    return this.closePromise;
  }

  private async closeAndRemoveDataDir(): Promise<void> {
    try {
      await super.close();
    } finally {
      await rm(this.ownedDataDir, { recursive: true, force: true });
    }
  }
}

export async function createTemporaryPostgres(): Promise<PGlite> {
  const ownedDataDir = await mkdtemp(join(tmpdir(), "studywam-postgres-"));
  let db: TemporaryPostgres | undefined;

  try {
    db = new TemporaryPostgres(ownedDataDir);
    await db.waitReady;
    return db;
  } catch (error) {
    if (db) {
      try {
        await db.close();
      } catch {
        // Keep the initialization error as the observable failure.
      }
    } else {
      try {
        await rm(ownedDataDir, { recursive: true, force: true });
      } catch {
        // Keep the constructor error as the observable failure.
      }
    }
    throw error;
  }
}
