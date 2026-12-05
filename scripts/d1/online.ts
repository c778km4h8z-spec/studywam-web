/**
 * Builds the two online endpoints for the migration scripts. Only the CLI entry points import this file; tests
 * never do. It refuses to run without --confirm-online, which the operator may pass only after the user has
 * approved this specific run (docs/D1_MIGRATION_PLAN.md: reading or writing production data needs approval).
 */
import { createClient } from "@supabase/supabase-js";
import { createD1HttpDatabase, d1Endpoint, supabaseClientEndpoint } from "./adapters.ts";
import type { MemoryEndpoint } from "./learningMemories.ts";

export async function connectOnline(args: string[]): Promise<{ supabase: MemoryEndpoint; d1: MemoryEndpoint }> {
  if (!args.includes("--confirm-online")) {
    throw new Error("Refusing to connect: this script touches production data. Get the user's approval, then pass --confirm-online.");
  }
  const need = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name}`);
    return value;
  };
  const client = createClient(need("SUPABASE_URL"), need("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const d1 = createD1HttpDatabase({ accountId: need("CF_ACCOUNT_ID"), databaseId: need("CF_D1_DATABASE_ID"), apiToken: need("CF_API_TOKEN") });
  return { supabase: supabaseClientEndpoint(client), d1: d1Endpoint(d1) };
}
