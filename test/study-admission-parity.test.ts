import test from "node:test";
import assert from "node:assert/strict";
import { admissionDatabase, admissionUser, admissionOrder, admissionReadClient } from "./study-admission-support.ts";
import { loadEffectiveEntitlement } from "../cloudflare/compat/_lib/effective-entitlement.ts";
import { assertStudyModeFeature } from "../cloudflare/compat/_lib/feature-access.ts";
import { featurePlansForMode } from "../cloudflare/api/ai/studyAdmission.ts";

test("SQL admission and TypeScript agree across plans, expiry, lifetime and pending advances", async () => {
  const db = await admissionDatabase();
  let cases = 0;
  try {
    for (const plan of ["free", "plus", "pro", "max"]) for (const expired of [false, true]) {
      for (const unlocked of [false, true]) for (const order of ["none", "active", "expired"]) {
        const id = await admissionUser(db, plan, expired, unlocked);
        if (order !== "none") await admissionOrder(db, id, order === "expired");
        const client = admissionReadClient(db);
        const resolved = await loadEffectiveEntitlement(client, id);
        for (const mode of ["solve", "explain", "chat"]) {
          const label = JSON.stringify({plan,expired,unlocked,order,mode});
          const row = (await db.query<{admission:string;effective_plan_key:string}>(
            "select * from public.study_access_decision($1,$2::text[])", [id,featurePlansForMode(mode)])).rows[0]!;
          let decision = "ok";
          try { await assertStudyModeFeature(client,id,mode); }
          catch(error) { decision = (error as { reason: string }).reason; }
          assert.equal(row.effective_plan_key,resolved.effectivePlanKey,label);
          assert.equal(row.admission,decision,label);
          cases++;
        }
      }
    }
    assert.equal(cases,144);
  } finally { await db.close(); }
});
