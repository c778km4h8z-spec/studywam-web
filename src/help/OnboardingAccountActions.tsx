import { Link } from "react-router-dom";
import { onboardingCopy as copy } from "../copy/onboarding.ts";
import { useHelpOnboarding } from "./OnboardingProvider.tsx";

export function HelpAccountActions() {
  const guide = useHelpOnboarding();
  if (!guide?.available) return null;
  return <section className="my-section help-onboarding-account">
    <h2>{copy.accountTitle}</h2>
    <div className="help-onboarding-account-actions">
      <Link className="msc-btn msc-btn-secondary" to="/help">{copy.help}</Link>
      <button type="button" className="msc-btn msc-btn-secondary help-onboarding-reopen" onClick={event => guide.reopen(event.currentTarget)}>{copy.reopen}</button>
    </div>
    <p className="help-onboarding-detail">{copy.localNote}</p>
  </section>;
}
