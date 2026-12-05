import { connectStudyOnline } from "./studyDomainOnline.ts";
import { connectStudyRest } from "./studyDomainRest.ts";
import { STUDY_TABLES,verifyStudyDomain } from "./studyDomainMigration.ts";

/** `--source=rest` reads Supabase over HTTPS (PostgREST, service_role) instead of a Postgres TCP connection. */
if(process.argv[1] && import.meta.url===new URL(`file://${process.argv[1]}`).href) {
  const args=process.argv.slice(2);
  let online:{supabase:Parameters<typeof verifyStudyDomain>[0];destination:Parameters<typeof verifyStudyDomain>[1];
    tables?:typeof STUDY_TABLES[number][];skipped?:typeof STUDY_TABLES[number][];close():Promise<void>}|undefined;
  const started=Date.now();
  try {
    online=args.includes("--source=rest") ? await connectStudyRest(args,"verify") : await connectStudyOnline(args,"verify");
    for(const table of online.skipped??[])console.log(`${table[0]}: SKIPPED (rehearsal: service_role cannot SELECT)`);
    const result=await verifyStudyDomain(online.supabase,online.destination,online.tables??STUDY_TABLES);
    for(const row of result)console.log(`${row.table}: source=${row.source} target=${row.target} different=${row.different}`);
    console.log(`verify finished in ${((Date.now()-started)/1000).toFixed(1)}s`);
    if(result.some(row=>row.different||row.source!==row.target))throw new Error("study_domain_mismatch");
  } catch(error) { console.error(`verify failed: ${String((error as Error)?.message??error)}`);process.exitCode=1; }
  finally { await online?.close(); }
}
