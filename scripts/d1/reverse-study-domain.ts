import { connectStudyOnline } from "./studyDomainOnline.ts";
import { copyStudyDomain,pruneStudyDomain,verifyStudyDomain } from "./studyDomainMigration.ts";

if(process.argv[1] && import.meta.url===new URL(`file://${process.argv[1]}`).href) {
  let online:Awaited<ReturnType<typeof connectStudyOnline>>|undefined;
  try {
    online=await connectStudyOnline(process.argv.slice(2),"reverse");
    await pruneStudyDomain(online.destination,online.supabase);
    await copyStudyDomain(online.destination,online.supabase,"reverse",(table,count)=>console.log(`${table}: ${count} rows copied back`));
    const result=await verifyStudyDomain(online.supabase,online.destination);
    for(const row of result)console.log(`${row.table}: source=${row.source} target=${row.target} different=${row.different}`);
    if(result.some(row=>row.different||row.source!==row.target))throw new Error("reverse_verify_mismatch");
  } catch(error) { console.error(`reverse failed: ${String((error as Error)?.message??error)}`);process.exitCode=1; }
  finally { await online?.close(); }
}
