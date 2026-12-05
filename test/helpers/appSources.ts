import { readFile, readdir } from "node:fs/promises";

const root = new URL("../../", import.meta.url);

export function readSource(path: string): Promise<string> {
  return readFile(new URL(path, root), "utf8");
}

export async function readAppFile(): Promise<string> {
  try { return await readSource("src/App.tsx"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return readSource("src/App.jsx");
  }
}

export async function readAppHostSources(): Promise<string> {
  const paths: string[] = [];
  async function visit(path: string): Promise<void> {
    let entries;
    try { entries = await readdir(new URL(path, root), { withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) await visit(child);
      else if (/\.[jt]sx?$/.test(entry.name)) paths.push(child);
    }
  }
  await visit("src/app/runtime");
  // These extracted App-owned actions live beside their feature. Do not scan
  // every feature hook: those include the legitimate session owners.
  for (const path of [
    "src/backup/useStudyBackupActions.ts", "src/history/useHistoryPersistence.ts",
    "src/history/useHistoryActions.ts", "src/wrongBook/useWrongBookActions.ts",
    "src/wrongBook/useWrongBookReviewActions.ts", "src/flashcards/useFlashcardActions.ts",
    "src/explain/useExplainNavigation.ts", "src/review/useReviewRuntime.ts",
  ]) paths.push(path);
  return [await readAppFile(), ...await Promise.all(paths.sort().map(readSource))].join("\n");
}
