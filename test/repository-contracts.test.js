import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("云备份迁移只给 authenticated 读取权限，写入保留给服务端角色", async () => {
  const [sql, boundaryPatch] = await Promise.all([
    readFile(new URL("../supabase_cloud_backup.sql", import.meta.url), "utf8"),
    readFile(new URL("../supabase_cloud_backup_service_boundary.sql", import.meta.url), "utf8"),
  ]);
  for (const table of ["study_records", "study_backup_sync_state"]) {
    assert.match(
      sql,
      new RegExp(`revoke all on table public\\.${table} from authenticated;`)
    );
    assert.match(
      sql,
      new RegExp(`grant select on table public\\.${table} to authenticated;`)
    );
    assert.match(
      sql,
      new RegExp(`grant select, insert, update, delete on table public\\.${table} to service_role;`)
    );
    assert.match(
      boundaryPatch,
      new RegExp(`revoke all on table public\\.${table} from authenticated;`)
    );
    assert.match(
      boundaryPatch,
      new RegExp(`grant select, insert, update, delete on table public\\.${table} to service_role;`)
    );
  }
});

test("会话图片保存在本地 History，普通云历史仍不上传图片", async () => {
  const [app, backup, storage] = await Promise.all([
    readAppFile(),
    readFile(new URL("../src/studyBackup.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/localStudyStorage.ts", import.meta.url), "utf8"),
  ]);

  const wrongActions = await readSource("src/wrongBook/useWrongBookActions.ts");
  const reviewActions = await readSource("src/wrongBook/useWrongBookReviewActions.ts");
  const backupActions = await readSource("src/backup/useStudyBackupActions.ts");
  const persistence = await readSource("src/history/useHistoryPersistence.ts");
  assert.match(app, /useHistoryPersistence\(/);
  assert.match(app, /useWrongBookActions\(/);
  assert.match(app, /useStudyBackupActions\(/);
  const images = await readSource("src/history/historyImages.ts");
  assert.match(images, /buildHistoryMessageRecordList/);
  assert.match(persistence, /persistHistoryMessageImages/);
  assert.match(images, /historyImageId\(/);
  assert.match(images, /dataUrlToBlob\(/);
  assert.match(wrongActions, /selectWrongBookImagesForPersistence/);
  // Phase 5–7 起页面靠 route props 接收，这条桥的写法从 JSX prop 变成对象属性。
  assert.match(await readSource("src/app/runtime/routes/wrongBook.ts"), /addEntry: addManualWrongBookEntry,/);
  assert.match(backupActions, /canStoreImages: true/);
  assert.match(reviewActions, /deleteWrongBookImages\(historyOwnerId, imageIds\)/);
  assert.match(wrongActions, /deleteWrongBookImages\(historyOwnerId, newImageIds\)/);
  assert.match(backup, /canStoreImages = false/);
  assert.match(backup, /sessionImageIds/);
  assert.match(storage, /canStoreImages = false/);
  assert.match(storage, /history-img-/);
});
