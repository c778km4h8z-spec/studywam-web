import { useEffect, useRef, useState } from "react";
import { authCopy } from "../copy/auth.ts";
import { getLocale } from "../i18n/locale.ts";
import type { ThemeName } from "../theme.ts";
import { loadTurnstile, turnstileSiteKey, type CaptchaAction } from "./turnstile.ts";

/** Managed Turnstile, rendered explicitly above the submit button. Most people never see it ("interaction-only");
 * it shows a checkbox only when Cloudflare wants one. `resetKey` changes after every request, since a token is single-use. */
export default function TurnstileWidget({ action, theme, resetKey, onToken }: {
  action: CaptchaAction; theme: ThemeName; resetKey: number; onToken: (token: string | null) => void;
}) {
  const box = useRef<HTMLDivElement | null>(null), widget = useRef<string | null>(null);
  const latest = useRef(onToken); latest.current = onToken;
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let live = true;
    void loadTurnstile().then(api => {
      if (!live || !box.current) return;
      widget.current = api.render(box.current, {
        sitekey: turnstileSiteKey(), action, appearance: "interaction-only", theme: theme === "night" ? "dark" : "light",
        language: getLocale() === "zh" ? "zh-CN" : "en",
        callback: token => { setProblem(""); latest.current(token); },
        "expired-callback": () => { latest.current(null); setProblem(authCopy.captchaExpired); },
        "error-callback": () => { latest.current(null); setProblem(authCopy.captchaFailed); },
        "timeout-callback": () => { latest.current(null); if (widget.current) api.reset(widget.current); },
      });
    }).catch(() => { if (live) { latest.current(null); setProblem(authCopy.captchaLoadFailed); } });
    return () => {
      live = false; latest.current(null);
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [action, theme]);

  useEffect(() => {
    if (resetKey && widget.current) { window.turnstile?.reset(widget.current); latest.current(null); }
  }, [resetKey]);

  return <div className="swam-turnstile" role="group" aria-label={authCopy.captchaLabel}>
    <div ref={box} />
    {problem && <p className="swam-turnstile__problem" role="status">{problem}</p>}
  </div>;
}
