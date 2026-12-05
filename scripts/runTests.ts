import { readdir } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Local workerd/PGlite and multi-megabyte Explain fixtures keep their existing
// deadlines without competing with four SSR/SQL processes on small CI machines.
const root = fileURLToPath(new URL("../", import.meta.url));
const files = (await readdir(new URL("../test/", import.meta.url)))
  .filter(name => /\.test\.(?:js|ts)$/.test(name)).sort().map(name => `test/${name}`);
const intensiveFiles = new Set([
  "test/chatgpt-worker.test.ts",
  "test/combined-service-worker.test.ts",
  "test/notebook-materials-worker.test.ts",
  "test/study-background-observer-worker.test.ts",
  "test/study-image-stream-worker.test.ts",
  "test/explain-context-overflow-recovery.test.ts",
]);
for (const file of intensiveFiles) {
  if (!files.includes(file)) throw new Error(`Missing resource-intensive test: ${file}`);
}
const batches = [
  { name: "resource-intensive", concurrency: 1, files: files.filter(file => intensiveFiles.has(file)) },
  { name: "ordinary", concurrency: 4, files: files.filter(file => !intensiveFiles.has(file)) },
];
if (new Set(batches.flatMap(batch => batch.files)).size !== files.length) {
  throw new Error("Test batches must include every test file exactly once");
}
// A file that never finishes loading (or never exits) is outside --test-timeout and silences the whole run until the
// build's own limit kills it with no clue. After this long without output, name the test files still running and stop.
const IDLE_LIMIT_MS = Number(process.env.TEST_IDLE_LIMIT_MS) || 8 * 60_000;
/** The per-file processes the runner started (its direct children), with how long each has been running. */
function stillRunning(runner: number | undefined): string {
  try {
    const rows = execFileSync("ps", ["-eo", "pid=,ppid=,etimes=,args="], { encoding: "utf8" }).split("\n");
    const mine = rows.map(row => row.trim().split(/\s+/)).filter(([, ppid]) => Number(ppid) === runner)
      .map(([pid, , seconds, ...args]) => `pid ${pid}, ${seconds}s: ${args.filter(arg => /\.test\.(?:js|ts)$/.test(arg)).join(" ") || args.join(" ")}`);
    return mine.join("\n") || "(none found)";
  } catch { return "(ps unavailable)"; }
}
// The cloud build sets the real frontend Supabase config for `npm run build`. Tests must never see it: a test that
// SSR-loads src/auth/supabase.ts under JSDOM would create a real client whose auto-refresh timer keeps the file's
// process alive forever (the four-file hang behind every main build since #107). Only the test processes drop it.
const testEnv = { ...process.env };
delete testEnv.VITE_SUPABASE_URL;
delete testEnv.VITE_SUPABASE_PUBLISHABLE_KEY;
for (const batch of batches) {
  console.log(`# ${batch.name}: ${batch.files.length}/${files.length} files, concurrency ${batch.concurrency}`);
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--experimental-strip-types", "--test", "--test-reporter=tap",
      "--test-timeout=300000", `--test-concurrency=${batch.concurrency}`, ...batch.files,
    ], { cwd: root, env: testEnv, stdio: ["inherit", "pipe", "pipe"], detached: true });
    let last = Date.now();
    const forward = (target: NodeJS.WriteStream) => (chunk: Buffer) => { last = Date.now(); target.write(chunk); };
    child.stdout!.on("data", forward(process.stdout));
    child.stderr!.on("data", forward(process.stderr));
    const watchdog = setInterval(() => {
      if (Date.now() - last < IDLE_LIMIT_MS) return;
      clearInterval(watchdog);
      console.log(`# watchdog: no test output for ${Math.round(IDLE_LIMIT_MS / 1000)}s in the ${batch.name} batch; test files still running:`);
      console.log(stillRunning(child.pid).split("\n").map(line => `#   ${line}`).join("\n"));
      // The runner and its per-file processes share one process group: stop them all, or orphans keep the build alive.
      try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }, 15_000);
    child.once("error", reject);
    child.once("close", code => { clearInterval(watchdog); resolve(code ?? 1); });
  });
  if (code !== 0) process.exitCode = code;
}
