import { useEffect, useMemo, useRef, useState } from "react";
import { useEntitlement } from "../account/EntitlementProvider.tsx";
import { readImagesAsCompressedBase64, type CompressedStudyImage } from "../images/imageCompression.ts";
import { maxImagesPerTurnForPlan } from "../../shared/billing.ts";
import { MULTIPLAYER_IMAGES_MAX } from "../../shared/multiplayerProtocol.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import { fetchImage, uploadImage, type MultiplayerAuth } from "./multiplayerApi.ts";
import { RoomImageCache } from "./roomImages.ts";

// Identity guard for refreshed credentials; the server still verifies the token itself.
function tokenOwner(token: string | null | undefined): string | null {
  try {
    const payload = token?.split(".")[1];
    if (!payload) return null;
    const sub: unknown = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).sub;
    return typeof sub === "string" ? sub : null;
  } catch { return null; }
}

export type RoomDraftImage = {
  key: number; file: File; dataUrl: string; status: "compressing" | "uploading" | "ready" | "failed";
  image?: CompressedStudyImage; imageId?: string; pending?: Promise<void>;
};

/** A scope owns the draft and its serial preparation queue. Removed entries never rejoin it. */
export function useRoomImages(onError: (message: string) => void, scope: string, auth: MultiplayerAuth, roomId: string, enabled = true) {
  const { entitlement, allFreeMode, canUploadImages } = useEntitlement();
  const [, redraw] = useState(0), latest = useRef({ onError, auth }); latest.current = { onError, auth };
  const current = useMemo(() => ({ active: true, enabled: true, permitted: true, locked: false,
    entries: [] as RoomDraftImage[], nextKey: 0, tail: Promise.resolve() }), [scope]);
  const previous = useRef(current);
  if (previous.current !== current) { previous.current.active = false; previous.current = current; }
  current.enabled = enabled; current.permitted = canUploadImages;
  const notify = () => { if (current.active) redraw(value => value + 1); };
  const release = (entry: RoomDraftImage) => URL.revokeObjectURL(entry.dataUrl);
  useEffect(() => {
    current.active = true;
    return () => { current.active = false; current.entries.forEach(release); current.entries = []; };
  }, [current]);
  const allowed = enabled && canUploadImages && !current.locked;
  const maxImages = Math.min(MULTIPLAYER_IMAGES_MAX, allFreeMode ? maxImagesPerTurnForPlan("max")
    : entitlement ? entitlement.maxImagesPerTurn ?? maxImagesPerTurnForPlan(entitlement.effectivePlanKey || entitlement.planKey) : maxImagesPerTurnForPlan("free"));
  const contains = (entry: RoomDraftImage) => current.active && current.enabled && current.entries.includes(entry);
  const prepare = (entry: RoomDraftImage): Promise<void> => {
    if (entry.pending) return entry.pending;
    if (!contains(entry) || current.locked || !current.permitted || entry.status === "ready") return Promise.resolve();
    entry.status = entry.image ? "uploading" : "compressing";
    // Capture the original credentials. A late 401 must never refresh through a new scope's account.
    const original = { ...latest.current.auth };
    const captured: MultiplayerAuth = { accessToken: original.accessToken, ...(original.getSession ? { getSession: async options => {
      if (!contains(entry)) return null;
      const session = await original.getSession!(options);
      return contains(entry) && tokenOwner(session?.access_token) === scope.split("/")[0] ? session : null;
    } } : {}) };
    const pending = current.tail.then(async () => {
      try {
        if (!contains(entry)) return;
        if (current.locked || !current.permitted) { entry.status = "failed"; return; }
        if (!entry.image) {
          const read = await readImagesAsCompressedBase64([entry.file]);
          if (!contains(entry)) return;
          if (!read.images.length) throw new Error(read.errors[0] || copy.imageUploadFailed);
          entry.image = read.images[0];
        }
        if (!contains(entry)) return;
        if (current.locked || !current.permitted) { entry.status = "failed"; return; }
        entry.status = "uploading"; notify();
        const id = await uploadImage(captured, roomId, { mediaType: entry.image.mediaType, data: entry.image.base64 });
        if (!contains(entry)) return;
        entry.imageId = id; entry.status = "ready";
      } catch (cause) {
        if (!contains(entry)) return;
        entry.status = "failed";
        if ((cause as { reason?: string })?.reason === "images_locked") {
          current.locked = true;
          // Stop later work, and leave attachments removable without offering a forbidden retry.
          for (const queued of current.entries) if (queued.status !== "ready") queued.status = "failed";
          latest.current.onError(copy.imagesNotAllowed);
        } else latest.current.onError(copy.imageUploadFailed);
      } finally {
        if (current.active && current.entries.includes(entry)) { entry.pending = undefined; notify(); }
      }
    });
    entry.pending = pending; current.tail = pending; notify();
    return pending;
  };
  const add = (files: File[]) => {
    if (!allowed || !current.active || !current.enabled || !current.permitted || current.locked || !files.length) return;
    const remaining = maxImages - current.entries.length;
    if (remaining <= 0) { onError(solveSessionCopy.imageLimit(maxImages)); return; }
    onError(files.length > remaining ? solveSessionCopy.imageLimitDropped(maxImages) : "");
    for (const file of files.slice(0, remaining)) {
      const entry: RoomDraftImage = { key: current.nextKey++, file, dataUrl: URL.createObjectURL(file), status: "compressing" };
      current.entries.push(entry); void prepare(entry);
    }
    notify();
  };
  const images = current.entries;
  return { allowed, images, busy: images.some(entry => entry.status === "compressing" || entry.status === "uploading"),
    ready: images.every(entry => entry.status === "ready"), add,
    retry: (entry: RoomDraftImage) => { if (allowed && entry.status === "failed") { onError(""); void prepare(entry); } },
    remove: (index: number) => { const [entry] = current.entries.splice(index, 1); if (entry) release(entry); notify(); },
    clear: () => { current.entries.forEach(release); current.entries = []; notify(); } };
}

/** Display cache only: uploads belong to the draft's original scope. */
export function useRoomImageCache(auth: MultiplayerAuth, roomId: string, ownerId: string) {
  const latest = useRef(auth); latest.current = auth;
  const cache = useMemo(() => new RoomImageCache(ref => fetchImage(latest.current, ref)), [roomId, ownerId]);
  useEffect(() => () => cache.release(), [cache]);
  return { cache };
}
