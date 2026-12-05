import { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import { appendSpeechText, speechErrorMessage } from "./voiceInput.ts";
import { conversationCopy as cc } from "./copy/conversation.ts";
import { intlLocale } from "./i18n/locale.ts";
import { prefersReducedMotion } from "./ui/motion.ts";

// 浏览器语音识别：TS 的 DOM 库还没有这套类型，这里按本组件用到的部分定义最小形状。
interface SpeechRecognitionResultLike {
  0?: { transcript?: string };
}
interface SpeechRecognitionEventLike {
  results?: ArrayLike<SpeechRecognitionResultLike> | SpeechRecognitionResultLike[];
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function speechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export default function VoiceInputButton({
  value,
  onChange,
  disabled = false,
  label = cc.voiceDefault,
}: {
  value: unknown;
  onChange: (next: string) => void;
  disabled?: boolean;
  label?: string;
}) {
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const listeningRef = useRef(false);
  const [listening, setListening] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduceMotion(prefersReducedMotion());
    sync();
    media.addEventListener("change", sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    return () => {
      media.removeEventListener("change", sync);
      observer.disconnect();
    };
  }, []);
  const [error, setError] = useState("");
  const supported = Boolean(speechRecognitionConstructor());

  useEffect(() => () => {
    listeningRef.current = false;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onend = null;
      recognition.stop();
    }
  }, []);

  const stopListening = () => {
    listeningRef.current = false;
    setListening(false);
    recognitionRef.current?.stop();
  };

  const toggleListening = () => {
    if (disabled) return;
    if (listeningRef.current) {
      stopListening();
      return;
    }

    const Recognition = speechRecognitionConstructor();
    if (!Recognition) {
      setError(cc.voiceUnsupported);
      return;
    }

    setError("");
    const recognition = new Recognition();
    const originalText = String(value ?? "");
    let transcript = "";
    // 识别语言跟随界面语言：英文界面按英文识别。
    recognition.lang = intlLocale();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      listeningRef.current = true;
      setListening(true);
    };
    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      transcript = Array.from(event.results || [])
        .map((result) => result?.[0]?.transcript || "")
        .join("");
      onChange(appendSpeechText(originalText, transcript));
    };
    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (event.error !== "aborted") setError(speechErrorMessage(event.error));
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      listeningRef.current = false;
      setListening(false);
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      listeningRef.current = false;
      setListening(false);
      setError(cc.voiceStartFailed);
    }
  };

  return (
    <div className="msc-voice-input">
      <button
        type="button"
        className={`msc-btn msc-btn-ghost msc-btn-sm msc-voice-input-button${
          listening ? ` is-listening${reduceMotion ? "" : " is-listening-pulse"}` : ""
        }`}
        onClick={toggleListening}
        disabled={disabled}
        aria-pressed={listening}
        aria-label={listening ? cc.voiceStop : label}
        title={supported ? (listening ? cc.voiceStop : cc.voiceStart) : cc.voiceUnsupportedShort}
      >
        {listening ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
        <span>{listening ? cc.stop : label}</span>
      </button>
      {error && <span className="msc-voice-input-error" role="status">{error}</span>}
    </div>
  );
}
