import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { notebooksCopy } from "../src/copy/notebooks.ts";

const source = await readSource("src/wrongBook/useWrongBookReviewActions.ts");

for (const action of ["deleteEntriesConfirmed", "resetAll"]) {
  test(`${action}: confirmation reaches local persistence and cloud deletion`, async () => {
    const start = source.indexOf(`  const ${action} = async (`);
    assert.ok(start >= 0);
    const end = source.indexOf("\n  };", start);
    const declaration = source.slice(start, end + "\n  };".length);
    const events: string[] = [];
    const entry = { id: "entry-1", imageIds: ["image-1"] };
    const context = {
      notebooksCopy,
      window: { confirm: () => true },
      entries: [entry],
      setClassificationEditorEntryId: () => {},
      setContentEditorEntryId: () => {},
      solve: { setLastSavedEntryId: () => events.push("reset-saved-entry") },
      persist: (next: unknown[], options: { deletedEntries: unknown[] }) => {
        assert.equal(next.length, 0);
        assert.equal(options.deletedEntries[0], entry);
        events.push("persist");
        return true;
      },
      accessToken: "test-token",
      user: { id: "owner" },
      refreshSession: () => {},
      clearSession: () => {},
      historyOwnerId: "owner",
      entryImageIds: (item: typeof entry) => item.imageIds,
      deleteWrongBookCloudEntry: async (owner: string, id: string) => {
        assert.equal(owner, "owner");
        assert.equal(id, entry.id);
        events.push("cloud-delete");
        return true;
      },
      deleteWrongBookImages: async () => events.push("local-images-delete"),
      refreshLocalStudyData: async () => {},
      setLocalStorageError: (message: string) => assert.fail(message),
    };
    // App 是 TSX：先去掉类型注解再执行，被执行的逻辑与源码逐行对应。
    const { code } = await transform(declaration, { loader: "tsx", format: "esm", target: "es2022" });
    await runInNewContext(`${code}\n${action === "deleteEntriesConfirmed" ? `${action}(["entry-1"])` : `${action}()`}`, context);
    assert.deepEqual(events, ["reset-saved-entry", "persist", "cloud-delete", "local-images-delete"]);
  });
}
