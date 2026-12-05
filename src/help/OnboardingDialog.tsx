import { useEffect, useId, useRef, type RefObject } from "react";
import { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { onboardingCopy as copy } from "../copy/onboarding.ts";

export default function HelpOnboardingDialog({ step, onStepChange, onSkip, onFinish, storageNotice = "", returnFocus }: {
  step: number; onStepChange: (step: number) => void;
  onSkip: () => void; onFinish: () => void; storageNotice?: string; returnFocus?: RefObject<HTMLElement>;
}) {
  const headingId = useId();
  const bodyId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dialogRef = useModalFocus<HTMLDivElement>(true, onSkip, { initialFocus: "container", preventScroll: true, returnFocus });
  const current = copy.steps[step];
  useEffect(() => {
    if (dialogRef.current) dialogRef.current.scrollTop = 0;
    titleRef.current?.focus({ preventScroll: true });
  }, [step]);

  return <MotionLayer className="help-onboarding-layer">
    <div ref={dialogRef} className="help-onboarding-dialog" role="dialog" aria-modal="true"
      aria-labelledby={headingId} aria-describedby={bodyId} tabIndex={-1}>
      <header className="help-onboarding-header">
        <p className="help-onboarding-progress" role="status">{copy.progress(step + 1, copy.steps.length)}</p>
        <button type="button" className="msc-btn msc-btn-ghost help-onboarding-skip" onClick={onSkip}>{copy.skip}</button>
      </header>
      <div key={step} className="help-onboarding-step">
        <h2 id={headingId} ref={titleRef} tabIndex={-1}>{current.title}</h2>
        <p id={bodyId} className="help-onboarding-body">{current.body}</p>
        <p className="help-onboarding-detail">{current.note}</p>
      </div>
      {storageNotice && <p className="help-onboarding-storage" role="status">{storageNotice}</p>}
      <footer className="help-onboarding-footer">
        {step > 0 && <button type="button" className="msc-btn msc-btn-secondary help-onboarding-previous"
          onClick={() => onStepChange(step - 1)}>{copy.previous}</button>}
        <button type="button" className="msc-btn msc-btn-primary help-onboarding-next"
          onClick={() => step === copy.steps.length - 1 ? onFinish() : onStepChange(step + 1)}>
          {step === copy.steps.length - 1 ? copy.finish : copy.next}
        </button>
      </footer>
    </div>
  </MotionLayer>;
}
