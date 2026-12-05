import { useEffect, useState } from "react";
import { ImagePreviewStrip } from "../solve/conversationParts.tsx";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import type { RoomImage } from "../../shared/multiplayerProtocol.ts";
import type { RoomImageCache } from "./roomImages.ts";

/** The pictures of one message, read through the room's cache; one that cannot be read shows a note instead of a broken frame. */
export default function RoomMessageImages({ roomId, images, cache }: { roomId: string; images: readonly RoomImage[]; cache: RoomImageCache }) {
  const [urls, setUrls] = useState<(string | null)[] | null>(null);
  const key = images.map(image => `${image.uploaderId}/${image.id}`).join(",");
  useEffect(() => {
    let live = true;
    setUrls(null);
    void Promise.allSettled(images.map(image => cache.get({ roomId, uploaderId: image.uploaderId, imageId: image.id })))
      .then(results => { if (live) setUrls(results.map(result => result.status === "fulfilled" ? result.value : null)); });
    return () => { live = false; };
  }, [roomId, key, cache]);
  if (!urls) return null;
  const shown = urls.filter((url): url is string => url !== null);
  return <>
    <ImagePreviewStrip images={shown.map(dataUrl => ({ dataUrl }))} compact label={copy.sentImage} />
    {shown.length < urls.length && <p className="msc-teammates-image-missing" role="note">{copy.imageUnavailable}</p>}
  </>;
}
