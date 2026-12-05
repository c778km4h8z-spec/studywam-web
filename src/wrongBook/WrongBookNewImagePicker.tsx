import { useEffect, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import ImageViewer from "../ui/ImageViewer.tsx";
import { wrongBookCopy } from "../copy/wrongBook.ts";

export default function WrongBookNewImagePicker({
  files,
  onChange,
  maxImages = 4,
  disabled = false,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  maxImages?: number;
  disabled?: boolean;
}) {
  const [previews, setPreviews] = useState<string[]>([]);

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  return (
    <div className="msc-wrongbook-image-editor">
      <div className="msc-wrongbook-image-editor-heading">
        <span>{wrongBookCopy.imagesHeading(files.length, maxImages)}</span>
        {files.length < maxImages && (
          <label
            className="msc-btn msc-btn-ghost msc-btn-sm"
            role="button"
            tabIndex={disabled ? -1 : 0}
            aria-disabled={disabled || undefined}
            onKeyDown={activateHiddenFileInput}
          >
            <ImagePlus size={14} aria-hidden="true" />
            {wrongBookCopy.uploadImages}
            <input
              type="file"
              accept="image/*"
              multiple
              className="msc-visually-hidden"
              tabIndex={-1}
              disabled={disabled}
              onChange={(event) => {
                const available = Math.max(0, maxImages - files.length);
                const selected = Array.from(event.target.files || []).slice(0, available);
                if (selected.length) onChange([...files, ...selected]);
                event.target.value = "";
              }}
            />
          </label>
        )}
      </div>
      {files.length > 0 && (
        <div className="msc-wrongbook-edit-images">
          {files.map((file, index) => (
            <div className="msc-wrongbook-edit-image" key={`${file.name}-${file.lastModified}-${index}`}>
              <ImageViewer
                src={previews[index]}
                alt={wrongBookCopy.pendingImage(index + 1)}
                label={wrongBookCopy.pendingImage(index + 1)}
                className="msc-wrongbook-edit-image-viewer"
              />
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(files.filter((_item, itemIndex) => itemIndex !== index))}
                aria-label={wrongBookCopy.removeImage(index + 1)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
