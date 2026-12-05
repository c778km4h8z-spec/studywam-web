import { conversationCopy as cc } from "./copy/conversation.ts";
// 语音输入只负责把浏览器识别出的文字接到现有输入框末尾。
// 真正的浏览器 API 适配放在 VoiceInputButton 组件里，便于在不支持时优雅降级。
export function appendSpeechText(existing: unknown, spoken: unknown): string {
  const current = String(existing ?? "");
  const transcript = String(spoken ?? "").trim();
  if (!transcript) return current;
  if (!current.trim()) return transcript;
  return /\s$/.test(current) ? `${current}${transcript}` : `${current}\n${transcript}`;
}

export function speechErrorMessage(errorCode: unknown): string {
  switch (String(errorCode || "")) {
    case "not-allowed":
    case "service-not-allowed":
      return cc.voiceNotAllowed;
    case "no-speech":
      return cc.voiceNoSpeech;
    case "audio-capture":
      return cc.voiceNoMic;
    case "network":
      return cc.voiceNetwork;
    default:
      return cc.voiceUnavailable;
  }
}
