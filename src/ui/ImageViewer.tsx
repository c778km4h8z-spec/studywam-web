import Presence, { MotionLayer } from "./Presence.tsx";
import { createPortal } from "react-dom";
import { useState } from "react";
import { X } from "lucide-react";
import useModalFocus from "./useModalFocus.ts";
import { uiCopy } from "../copy/ui.ts";

type ImageViewerProps = {
  src?: string;
  alt?: string;
  label?: string;
  className?: string;
};

/**
 * A small, keyboard-accessible image trigger shared by study surfaces.
 * The thumbnail keeps conversations compact; the dialog is only mounted after
 * the user asks to inspect the original-sized image.
 */
export default function ImageViewer({
  src,
  alt = uiCopy.image,
  label = alt,
  className = "",
}: ImageViewerProps) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const dialogRef = useModalFocus(open, close);
  const triggerClassName = ["msc-image-viewer-trigger", className].filter(Boolean).join(" ");
  const dialogLabel = uiCopy.imageDialog(label || uiCopy.image);
  const appRoot = typeof document !== "undefined" ? document.querySelector(".msc-app") : null;

  if (!src) return null;

  const lightbox = open ? (
    <MotionLayer className="msc-image-lightbox">
      <button
        type="button"
        className="msc-image-lightbox-backdrop"
        aria-label={uiCopy.closePreview}
        tabIndex={-1}
        onClick={close}
      />
      <section
        ref={dialogRef}
        className="msc-image-lightbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={dialogLabel}
        tabIndex={-1}
      >
        <header className="msc-image-lightbox-head">
          <span>{label || uiCopy.image}</span>
          <button
            type="button"
            className="msc-image-lightbox-close"
            onClick={close}
            aria-label={uiCopy.closePreview}
            title={uiCopy.close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="msc-image-lightbox-content">
          <img
            className="msc-image-lightbox-image"
            src={src}
            alt={alt}
            onClick={close}
            title={uiCopy.collapseImage}
          />
        </div>
      </section>
    </MotionLayer>
  ) : null;

  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        onClick={() => setOpen(true)}
        aria-label={uiCopy.enlarge(label || uiCopy.image)}
        aria-haspopup="dialog"
        title={uiCopy.viewLarge}
      >
        <img src={src} alt={alt} />
      </button>

      <Presence>{lightbox && appRoot ? createPortal(lightbox, appRoot) : lightbox}</Presence>
    </>
  );
}
