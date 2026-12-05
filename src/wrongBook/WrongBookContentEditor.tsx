import { useEffect, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import ImageViewer from "../ui/ImageViewer.tsx";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { uiCopy } from "../copy/ui.ts";

type Props = {
  entry: { id: string; problem?: string; imageId?: string; imageIds?: string[] };
  canEditImages: boolean;
  maxImages?: number;
  loadImage: (imageId: string) => Promise<{ blob?: Blob } | null>;
  onSave: (changes: {
    problem: string;
    retainedImageIds: string[];
    newFiles: File[];
  }) => Promise<void>;
  onCancel: () => void;
};

function imageIdsFor(entry: Props["entry"]) {
  return entry.imageIds?.length ? entry.imageIds : entry.imageId ? [entry.imageId] : [];
}

export default function WrongBookContentEditor({
  entry,
  canEditImages,
  maxImages = 4,
  loadImage,
  onSave,
  onCancel,
}: Props) {
  const [problem, setProblem] = useState(String(entry.problem || ""));
  const [retainedImageIds, setRetainedImageIds] = useState(() => imageIdsFor(entry));
  const [existingPreviews, setExistingPreviews] = useState<Record<string, string>>({});
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [newPreviews, setNewPreviews] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const objectUrls: string[] = [];
    void Promise.all(retainedImageIds.map(async (imageId) => {
      const stored = await loadImage(imageId);
      if (!stored?.blob) return [imageId, ""] as const;
      const url = URL.createObjectURL(stored.blob);
      objectUrls.push(url);
      return [imageId, url] as const;
    })).then((items) => {
      if (!cancelled) setExistingPreviews(Object.fromEntries(items));
      else objectUrls.forEach((url) => URL.revokeObjectURL(url));
    }).catch(() => {
      if (!cancelled) setExistingPreviews({});
    });
    return () => {
      cancelled = true;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [entry.id, loadImage, retainedImageIds]);

  useEffect(() => {
    const urls = newFiles.map((file) => URL.createObjectURL(file));
    setNewPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [newFiles]);

  const totalImages = retainedImageIds.length + newFiles.length;
  const save = async () => {
    const cleanedProblem = problem.trim();
    if (!cleanedProblem) {
      setError(wrongBookCopy.problemEmpty);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave({
        problem: cleanedProblem,
        retainedImageIds: canEditImages ? retainedImageIds : imageIdsFor(entry),
        newFiles: canEditImages ? newFiles : [],
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : wrongBookCopy.editFailed);
      setSaving(false);
    }
  };

  return (
    <div className="msc-wrongbook-content-editor">
      <div className="msc-classification-title">{wrongBookCopy.editTitle}</div>
      <label className="msc-wrongbook-edit-label" htmlFor={`wrong-book-problem-${entry.id}`}>
        {wrongBookCopy.problemText}
      </label>
      <textarea
        id={`wrong-book-problem-${entry.id}`}
        className="msc-textarea"
        rows={4}
        value={problem}
        disabled={saving}
        onChange={(event) => setProblem(event.target.value)}
      />

      {canEditImages ? (
        <div className="msc-wrongbook-image-editor">
          <div className="msc-wrongbook-image-editor-heading">
            <span>{wrongBookCopy.imagesHeading(totalImages, maxImages)}</span>
            {totalImages < maxImages && (
              <label
                className="msc-btn msc-btn-ghost msc-btn-sm"
                role="button"
                tabIndex={saving ? -1 : 0}
                aria-disabled={saving || undefined}
                onKeyDown={activateHiddenFileInput}
              >
                <ImagePlus size={14} aria-hidden="true" />
                {wrongBookCopy.addImages}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="msc-visually-hidden"
                  tabIndex={-1}
                  disabled={saving}
                  onChange={(event) => {
                    const available = Math.max(0, maxImages - totalImages);
                    const selected = Array.from(event.target.files || []).slice(0, available);
                    if (selected.length) setNewFiles((current) => [...current, ...selected]);
                    event.target.value = "";
                  }}
                />
              </label>
            )}
          </div>
          {totalImages > 0 ? (
            <div className="msc-wrongbook-edit-images">
              {retainedImageIds.map((imageId, index) => (
                <div className="msc-wrongbook-edit-image" key={imageId}>
                  {existingPreviews[imageId]
                    ? (
                      <ImageViewer
                        src={existingPreviews[imageId]}
                        alt={wrongBookCopy.existingImage(index + 1)}
                        label={wrongBookCopy.existingImage(index + 1)}
                        className="msc-wrongbook-edit-image-viewer"
                      />
                    )
                    : <span>{wrongBookCopy.existingImageShort(index + 1)}</span>}
                  <button
                    type="button"
                    onClick={() => setRetainedImageIds((current) => current.filter((id) => id !== imageId))}
                    disabled={saving}
                    aria-label={wrongBookCopy.deleteExistingImage(index + 1)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              {newFiles.map((file, index) => (
                <div className="msc-wrongbook-edit-image" key={`${file.name}-${file.lastModified}-${index}`}>
                  <ImageViewer
                    src={newPreviews[index]}
                    alt={wrongBookCopy.newImage(index + 1)}
                    label={wrongBookCopy.newImage(index + 1)}
                    className="msc-wrongbook-edit-image-viewer"
                  />
                  <button
                    type="button"
                    onClick={() => setNewFiles((current) => current.filter((_item, itemIndex) => itemIndex !== index))}
                    disabled={saving}
                    aria-label={wrongBookCopy.removeNewImage(index + 1)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="msc-meta">{wrongBookCopy.noImages}</p>
          )}
        </div>
      ) : (
        <p className="msc-meta">{wrongBookCopy.imagesLocked}</p>
      )}

      {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
      <div className="msc-classification-actions">
        <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={save} disabled={saving}>
          {saving ? <><Loader2 size={13} className="msc-spin" />{wrongBookCopy.saving}</> : wrongBookCopy.saveChanges}
        </button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onCancel} disabled={saving}>
          {uiCopy.cancel}
        </button>
      </div>
    </div>
  );
}
