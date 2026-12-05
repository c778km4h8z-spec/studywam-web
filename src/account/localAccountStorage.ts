import { storageCopy } from "../copy/storage.ts";
export const ACCOUNT_LOCAL_STORAGE_KEYS = Object.freeze({
  entries: "error-log",
  flashcards: "flashcards",
  customChapters: "custom-chapters-v2",
  legacyCustomChapters: "custom-chapters",
  notebooks: "notebooks-v1",
  lastNotebook: "last-notebook-v1",
  notebookMigration: "notebooks-migration-v1",
  notebookMigrationPending: "notebooks-migration-pending-v1",
  subject: "study-subject",
  thinkingMode: "thinking-mode-v1",
  socraticTutorMode: "socratic-tutor-mode-v1",
  webSearchMode: "web-search-mode-v1",
  problemDraft: "msc-draft-problem-text",
  chatDraft: "msc-draft-chat-input",
  teammatesRoster: "teammates-roster-v1",
  teammateLooks: "teammate-looks-v1",
  teacherProfile: "teacher-profile-v1",
  teacherProfileUpdatedAt: "teacher-profile-updated-v1",
  teammateServerRounds: "teammate-server-rounds-v1",
  multiplayerNickname: "multiplayer-nickname-v1",
  multiplayerMemory: "multiplayer-memory-merged-v1",
  multiplayerHidden: "multiplayer-hidden-v1",
  multiplayerRead: "multiplayer-read-v1",
});

const ACCOUNT_STORAGE_PREFIX = "studywam-account-v1:";
const LEGACY_CLAIM_KEY = "studywam-account-v1:legacy-claim";
const MIGRATION_MARKER = "migration-complete";
// Only pre-account-storage keys may be claimed. Notebook data has always been
// account scoped; an unscoped value must never be assigned to a new account.
const MIGRATED_KEYS = [
  ACCOUNT_LOCAL_STORAGE_KEYS.entries,
  ACCOUNT_LOCAL_STORAGE_KEYS.flashcards,
  ACCOUNT_LOCAL_STORAGE_KEYS.customChapters,
  ACCOUNT_LOCAL_STORAGE_KEYS.legacyCustomChapters,
  ACCOUNT_LOCAL_STORAGE_KEYS.subject,
  ACCOUNT_LOCAL_STORAGE_KEYS.problemDraft,
  ACCOUNT_LOCAL_STORAGE_KEYS.chatDraft,
];

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function requireUserId(userId: unknown): string {
  const value = String(userId || "").trim();
  if (!value) throw new Error(storageCopy.ownerRequired);
  return value;
}

export function accountStorageKey(userId: unknown, key: string): string {
  return `${ACCOUNT_STORAGE_PREFIX}${encodeURIComponent(requireUserId(userId))}:${key}`;
}

export function readAccountStorageValue(
  userId: unknown,
  key: string,
  storage: StorageLike = localStorage
): string | null {
  return storage.getItem(accountStorageKey(userId, key));
}

export function writeAccountStorageValue(
  userId: unknown,
  key: string,
  value: string,
  storage: StorageLike = localStorage
): void {
  storage.setItem(accountStorageKey(userId, key), value);
}

export function removeAccountStorageValue(
  userId: unknown,
  key: string,
  storage: StorageLike = localStorage
): void {
  storage.removeItem(accountStorageKey(userId, key));
}

export function createAccountStorageAdapter(
  userId: unknown,
  storage: StorageLike = localStorage
): StorageLike {
  return {
    getItem: (key) => readAccountStorageValue(userId, key, storage),
    setItem: (key, value) => writeAccountStorageValue(userId, key, value, storage),
    removeItem: (key) => removeAccountStorageValue(userId, key, storage),
  };
}

/**
 * 旧版本把错题、卡片和草稿放在浏览器级全局 key 中。第一个升级后登录的账号
 * 可以认领这份旧数据；认领记录会阻止之后登录的其它账号再次复制同一份内容。
 * 旧 key 暂不删除，作为迁移后的人工恢复来源。
 */
export function migrateLegacyAccountStorage(
  userId: unknown,
  storage: StorageLike = localStorage,
  now: () => Date = () => new Date()
): { migrated: boolean; claimedLegacy: boolean; ownsLegacy: boolean } {
  const ownerId = requireUserId(userId);
  const markerKey = accountStorageKey(ownerId, MIGRATION_MARKER);

  let claimOwner = "";
  const rawClaim = storage.getItem(LEGACY_CLAIM_KEY);
  if (rawClaim) {
    try {
      claimOwner = String(JSON.parse(rawClaim)?.userId || "");
    } catch {
      // 损坏的认领标记不能让另一账号取得来源不明的旧数据。
      claimOwner = "unknown";
    }
  }

  const mayClaimLegacy = !claimOwner || claimOwner === ownerId;
  if (storage.getItem(markerKey) === "1") {
    return { migrated: false, claimedLegacy: false, ownsLegacy: mayClaimLegacy };
  }
  let copiedLegacy = false;
  if (mayClaimLegacy) {
    for (const key of MIGRATED_KEYS) {
      const destinationKey = accountStorageKey(ownerId, key);
      if (storage.getItem(destinationKey) !== null) continue;
      const legacyValue = storage.getItem(key);
      if (legacyValue === null) continue;
      storage.setItem(destinationKey, legacyValue);
      copiedLegacy = true;
    }

    if (!claimOwner) {
      storage.setItem(
        LEGACY_CLAIM_KEY,
        JSON.stringify({ version: 1, userId: ownerId, claimedAt: now().toISOString() })
      );
    }
  }

  storage.setItem(markerKey, "1");
  return { migrated: true, claimedLegacy: copiedLegacy, ownsLegacy: mayClaimLegacy };
}
