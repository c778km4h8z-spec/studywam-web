/** Durable, account-scoped receipts and retry snapshots, separate from prunable history. */
export type ConversationBaseline = { revision: number; hash: string; localHash: string };
export type ConversationSyncRecord = {
  baseline?: ConversationBaseline;
  pending?: { document: import("../../shared/conversationCloud.ts").ConversationDocument; placement?: import("../../shared/notebookStudy.ts").NotebookStudyPlacement; searchMetadata?: import("../../shared/conversationSearchMetadata.ts").ConversationSearchMetadata; hash: string; localHash: string; expectedRevision: number; operationId: string; images: { hash: string; blob: Blob }[] };
};
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("studywam-conversation-sync-v1", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("sync");
      req.result.createObjectStore("conflicts");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function conversationSyncStorage(ownerId: string, id: string, value?: ConversationSyncRecord): Promise<ConversationSyncRecord> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("sync", value ? "readwrite" : "readonly");
      const key = JSON.stringify([ownerId, id]);
      const req = value ? tx.objectStore("sync").put(value, key) : tx.objectStore("sync").get(key);
      tx.oncomplete = () => resolve(value || req.result || {});
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("conversation_local_storage_failed"));
    });
  } finally { db.close(); }
}
export async function archiveConversationConflict(ownerId: string, id: string, value: unknown) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("conflicts", "readwrite");
      tx.objectStore("conflicts").put(value, JSON.stringify([ownerId, id, crypto.randomUUID()]));
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function readConversationConflicts(ownerId: string): Promise<any[]> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("conflicts", "readonly");
      const request = tx.objectStore("conflicts").openCursor();
      const values: any[] = [];
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (JSON.parse(String(cursor.key))[0] === ownerId) values.push(cursor.value);
        cursor.continue();
      };
      tx.oncomplete = () => resolve(values);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
