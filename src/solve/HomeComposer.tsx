import SearchToggle from "../search/SearchToggle.tsx";
import HandIcon from "../ui/HandIcon.tsx";
import { paperSolveCopy as copy } from "../copy/paperSolve.ts";
import ThinkingToggle from "../ai/ThinkingToggle.tsx";
import SocraticTutorToggle from "../ai/SocraticTutorToggle.tsx";
import ComposerToolsMenu from "../ui/ComposerToolsMenu.tsx";
import { Loader2, LockKeyhole, Square } from "lucide-react";
import { ImagePreviewStrip } from "./conversationParts.tsx";
import type { PreviewImage, VoiceInputButtonComponent } from "./conversationParts.tsx";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import { imageFilesFromClipboard } from "../images/pasteImages.ts";
import { useState } from "react";
import { useAutosizeTextarea } from "../ui/useAutosizeTextarea.ts";
import { IME_COMPOSING_CLASS, isSubmitEnter } from "../ui/imeKeyboard.ts";
import { solvePageCopy as t } from "../copy/solvePage.ts";

interface HomeComposerProps {
  canUploadImages?: boolean;
  images: PreviewImage[];
  maxImages: number;
  busy?: boolean;
  imageError?: string;
  onSelectImages: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  onOpenSubscription?: () => void;
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  VoiceInputButton: VoiceInputButtonComponent;
  inputId?: string;
}

export function HomeComposer({
  canUploadImages,
  images,
  maxImages,
  busy,
  imageError,
  onSelectImages,
  onRemoveImage,
  onOpenSubscription,
  value,
  onChange,
  onSend,
  onStop,
  VoiceInputButton,
  inputId,
}: HomeComposerProps) {
  const canSend = Boolean(value.trim() || images.length) && !busy;
  const canAddImage = images.length < maxImages;
  const inputRef = useAutosizeTextarea(value);
  const [imeComposing, setImeComposing] = useState(false);
  const send = () => {
    if (canSend) onSend();
  };

  return (
    <div className="msc-home-composer" aria-busy={busy}>
      <div className="paper-home-input paper-notebook">
      <ImagePreviewStrip prepareUploads images={images} onRemove={onRemoveImage} label={t.imagesToSend} />
      <textarea
        ref={inputRef}
        id={inputId}
        className={`msc-home-composer-input${imeComposing ? ` ${IME_COMPOSING_CLASS}` : ""}`}
        rows={2}
        value={value}
        disabled={busy}
        placeholder={copy.homePlaceholder}
        aria-label={t.inputMessage}
        aria-keyshortcuts={imeComposing ? undefined : "Enter"}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => setImeComposing(true)}
        onCompositionEnd={() => setImeComposing(false)}
        onKeyDown={(event) => {
          if (isSubmitEnter(event)) {
            event.preventDefault();
            send();
          }
        }}
        onPaste={(event) => {
          if (busy || !canUploadImages || !canAddImage) return;
          const files = imageFilesFromClipboard(event.clipboardData);
          if (!files.length) return;
          event.preventDefault();
          onSelectImages(files);
        }}
      />
      <div className="msc-home-composer-toolbar">
        <div className="msc-home-composer-tools">
          {canUploadImages ? (
            canAddImage && (
              <label
                className="msc-home-tool-button"
                role="button"
                tabIndex={busy ? -1 : 0}
                aria-disabled={busy || undefined}
                aria-label={t.addImage}
                onKeyDown={activateHiddenFileInput}
              >
                {busy ? <Loader2 size={18} className="msc-spin" /> : <HandIcon name="image" />}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="msc-visually-hidden"
                  tabIndex={-1}
                  disabled={busy}
                  onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    if (files.length) onSelectImages(files);
                    event.target.value = "";
                  }}
                />
              </label>
            )
          ) : (
            <button
              type="button"
              className="msc-home-tool-button"
              onClick={onOpenSubscription}
              aria-label={t.imageLocked}
            >
              <LockKeyhole size={18} />
            </button>
          )}

          <ThinkingToggle /><SearchToggle /><SocraticTutorToggle /><ComposerToolsMenu><ThinkingToggle /><SearchToggle /><SocraticTutorToggle /></ComposerToolsMenu>
        </div>
        <div className="msc-home-composer-actions">
          <VoiceInputButton value={value} onChange={onChange} label={t.voiceInput} disabled={busy} />
          <button
            type="button"
            className="msc-btn msc-btn-primary msc-home-send"
            aria-label={busy ? t.stop : t.sendMessage}
            disabled={busy ? false : !canSend}
            onClick={busy ? onStop : send}
          >
            {busy ? <Square size={15} /> : <>{copy.send}<HandIcon name="send" /></>}
          </button>
        </div>
      </div>
      </div>
      {imageError && <p className="msc-error-msg">{imageError}</p>}
    </div>
  );
}


