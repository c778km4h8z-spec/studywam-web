/// <reference types="vite/client" />
import { useEffect, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import "./pwa.css";
import { getPwaRecovery } from "./recovery.ts";
import { pwaCopy } from "../copy/pwa.ts";

export default function PwaUpdatePrompt() {
  const recovery = getPwaRecovery();
  const [state, setState] = useState(() => recovery?.snapshot());
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setState(recovery?.snapshot());
    return recovery?.subscribe(() => {
      setState(recovery.snapshot());
      setDismissed(false);
    });
  }, [recovery]);

  const updateReady = state?.updateReady ?? false;
  const applyingUpdate = state?.applying ?? false;
  const applyUpdate = () => { void recovery?.applyUpdate(); };

  if (!updateReady || dismissed) return null;

  return (
    <div className="pwa-update-banner" role="status" aria-live="polite">
      <RefreshCw size={17} aria-hidden="true" />
      <p className="pwa-update-banner__message">{pwaCopy.updateAvailable}</p>
      <button
        className="pwa-update-banner__action"
        type="button"
        onClick={applyUpdate}
        disabled={applyingUpdate}
      >
        {applyingUpdate ? pwaCopy.refreshing : pwaCopy.refresh}
      </button>
      <button
        className="pwa-update-banner__close"
        type="button"
        onClick={() => {
          setDismissed(true);
        }}
        aria-label={pwaCopy.closeUpdate}
      >
        <X size={17} aria-hidden="true" />
      </button>
    </div>
  );
}
