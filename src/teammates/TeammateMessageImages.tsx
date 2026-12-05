import { useEffect, useState } from "react";
import { ImagePreviewStrip } from "../solve/conversationParts.tsx";
import { readTeammateImages } from "./teammateImages.ts";
import { teammatesCopy as copy } from "../copy/teammates.ts";

/** The pictures of one learner message, read from this browser's teammate image store. */
export default function TeammateMessageImages({ ownerId, sessionId, messageId, count = 1 }: { ownerId: string; sessionId: string; messageId: string; count?: number }) {
  const [urls, setUrls] = useState<string[]>([]), [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true, made: string[] = [];
    void readTeammateImages(ownerId, sessionId, messageId).then(images => {
      made = images.map(image => URL.createObjectURL(image.blob));
      if (live) { setUrls(made); setLoaded(true); } else made.forEach(url => URL.revokeObjectURL(url));
    }).catch(() => { if (live) setLoaded(true); });
    return () => { live = false; made.forEach(url => URL.revokeObjectURL(url)); };
  }, [ownerId, sessionId, messageId]);
  // Pictures this device does not have (not synced, failed to download, unreadable) show a note instead of a broken frame.
  return <>
    <ImagePreviewStrip images={urls.map(dataUrl => ({ dataUrl }))} compact label={copy.sentImage} />
    {loaded && urls.length < count && <p className="msc-teammates-image-missing" role="note">{copy.imageNotSynced(count - urls.length)}</p>}
  </>;
}
