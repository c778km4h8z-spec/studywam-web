import { useEffect, useRef, useState } from "react";
import { useFeatureAuth } from "./useFeatureAuth.ts";
import { featureRequest } from "./request.ts";
import { communityCopy } from "../copy/community.ts";
import { intlLocale } from "../i18n/locale.ts";
import { useLocation } from "react-router-dom";
import { maxGiftCopy } from "../copy/maxGift.ts";
const categories: Record<string, string> = communityCopy.categories;
type Feedback = {
  id: string;
  category: string;
  message: string;
  status: string;
  created_at: string;
};
export default function FeedbackPanel() {
  const location = useLocation();
  const input = useRef<HTMLTextAreaElement>(null);
  const { accessToken, refreshSession, user } = useFeatureAuth();
  const [category, setCategory] = useState("bug"),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [items, setItems] = useState<Feedback[]>([]);
  const requestId = useRef(crypto.randomUUID());
  useEffect(() => {
    const c = new AbortController();
    setItems([]);
    setMessage("");
    featureRequest(
      "community",
      { action: "mine" },
      { accessToken, getSession: refreshSession, signal: c.signal },
    )
      .then((d) => {
        if (!c.signal.aborted) setItems(d.items);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [(user as { id: string } | null)?.id, accessToken, refreshSession]);
  useEffect(() => {
    if (location.hash !== "#feedback") return;
    if (new URLSearchParams(location.search).get("help") === "max-gift") {
      setMessage(current => current || maxGiftCopy.feedbackDraft);
    }
    input.current?.focus({ preventScroll: true });
  }, [location.key, location.hash, location.search]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await featureRequest(
        "community",
        { action: "submit", id: requestId.current, category, message },
        { accessToken, getSession: refreshSession },
      );
      setNotice(communityCopy.sent);
      setMessage("");
      requestId.current = crypto.randomUUID();
      const d = await featureRequest(
        "community",
        { action: "mine" },
        { accessToken, getSession: refreshSession },
      );
      setItems(d.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="feedback" className="community-panel" aria-labelledby="feedback-title">
      <h2 id="feedback-title">{communityCopy.title}</h2>
      <p>
        {communityCopy.lead}
      </p>
      <form onSubmit={submit}>
        <label htmlFor="feedback-category">{communityCopy.type}</label>
        <select
          id="feedback-category"
          className="msc-input"
          value={category}
          disabled={busy}
          onChange={(e) => {
            setCategory(e.target.value);
            requestId.current = crypto.randomUUID();
          }}
        >
          {Object.entries(categories).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <label htmlFor="feedback-message">{communityCopy.details}</label>
        <textarea
          id="feedback-message" ref={input}
          className="msc-textarea"
          rows={4}
          minLength={5}
          required
          disabled={busy}
          value={message}
          onChange={(e) => {
            setMessage(e.target.value);
            requestId.current = crypto.randomUUID();
          }}
          placeholder={communityCopy.placeholder}
        />
        <div className="community-actions">
          <button
            className="msc-btn msc-btn-primary"
            disabled={busy || message.trim().length < 5}
          >
            {busy ? communityCopy.submitting : communityCopy.submit}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="community-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <details>
        <summary>{communityCopy.mine(items.length)}</summary>
        {!items.length ? (
          <p>{communityCopy.none}</p>
        ) : (
          items.map((item) => (
            <article className="community-row" key={item.id}>
              <div className="community-actions">
                <strong>{categories[item.category]}</strong>
                <span>
                  {item.status === "resolved" ? communityCopy.resolved : communityCopy.open} ·{" "}
                  {new Date(item.created_at).toLocaleDateString(intlLocale())}
                </span>
              </div>
              <p className="community-message">{item.message}</p>
            </article>
          ))
        )}
      </details>
    </section>
  );
}
