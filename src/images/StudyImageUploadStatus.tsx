import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useOptionalAuth } from "../auth/AuthContext.tsx";
import { prepareStudyImage, registerStudyDraftImage, markStudyDraftImageFailed, studyUploadKey, studyUploadState, subscribeStudyUploads, type UploadImage, type UploadState } from "./studyImagePreupload.ts";
import { retryImagePreparation } from "./useImageDraftPreparation.ts";
import { studyImageUploadCopy as copy } from "../copy/studyImageUpload.ts";
import "./studyImageUpload.css";
type Image = UploadImage & { preparation?: { id: string; state: "preparing" | "failed" } };
export function StudyImageUploadStatus({ image }: { image: Image }) {
  const auth = useOptionalAuth();
  const owner = auth?.user?.id || "";
  const owned = registerStudyDraftImage(image, owner);
  const [snapshot, setSnapshot] = useState<{ owner: string; image: Image; state: UploadState } | null>(null);
  useEffect(() => {
    if (!owned || !owner || !auth?.accessToken || image.preparation || !image.base64) return;
    let live = true, key: string | null = null;
    const update = () => { if (live) setSnapshot({ owner, image, state: studyUploadState(key, image, owner) || "uploading" }); };
    const unsubscribe = subscribeStudyUploads(update);
    void (async () => {
      key = await studyUploadKey(image, owner);
      if (!live) return;
      update();
      await prepareStudyImage(image, { accessToken: auth.accessToken, getSession: auth.refreshSession });
    })().catch(() => { if (live) markStudyDraftImageFailed(image, owner); }).finally(update);
    return () => { live = false; unsubscribe(); };
  }, [owned, owner, auth?.accessToken, auth?.refreshSession, image]);
  const state = image.preparation?.state || (snapshot?.owner === owner && snapshot.image === image ? snapshot.state : owned ? "uploading" : "inline");
  const pending = state === "preparing" || state === "uploading";
  const label = state === "preparing" ? copy.preparing : state === "uploading" ? copy.uploading : state === "ready" ? copy.ready : state === "inline" ? copy.inline : copy.failed;
  const retry = () => {
    if (image.preparation) { retryImagePreparation(image); return; }
    if (!auth || !owner) return;
    void prepareStudyImage(image, { accessToken: auth.accessToken, getSession: auth.refreshSession }, true).catch(() => markStudyDraftImageFailed(image, owner));
  };
  return <span className={`msc-study-image-status is-${state}`} role="status" aria-label={label}>
    {pending ? <Loader2 size={22} className="msc-spin" aria-hidden="true" /> : state === "failed"
      ? <button type="button" className="msc-study-image-retry" onClick={retry}>{copy.retry}</button>
      : <span className="msc-study-image-label">{label}</span>}
  </span>;
}
