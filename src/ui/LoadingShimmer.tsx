import { useEffect, useState } from "react";
import "./LoadingShimmer.css";

type LoadingShimmerProps = {
  variant?: "profile" | "context" | "tools";
  label?: string;
  /** null keeps the placeholder until the parent replaces it (pages with no other loading cue). */
  expiresAfterMs?: number | null;
};

export default function LoadingShimmer({ variant = "context", label, expiresAfterMs = 8_000 }: LoadingShimmerProps) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (expiresAfterMs === null) return;
    const timeout = setTimeout(() => setExpired(true), expiresAfterMs);
    return () => clearTimeout(timeout);
  }, [expiresAfterMs]);
  if (expired) return null;
  return <div className={`msc-loading-shimmer is-${variant}`} role={label ? "status" : undefined} aria-busy={label ? true : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <div className="msc-loading-shimmer-shapes" aria-hidden="true">
      <span className="msc-loading-shimmer-bar" />
      <span className="msc-loading-shimmer-bar" />
      {variant !== "context" && <span className="msc-loading-shimmer-bar" />}
    </div>
  </div>;
}
