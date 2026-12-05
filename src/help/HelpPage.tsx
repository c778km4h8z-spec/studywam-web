import { useEffect } from "react";
import { Link } from "react-router-dom";
import { helpCopy as copy } from "../copy/help.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import "./help.css";

const SECTION_IDS = ["study", "teacherTeammates", "multiplayer", "notebooks", "review", "memory", "plans", "data", "platforms"] as const;

export default function HelpPage({ signedIn = true }: { signedIn?: boolean }) {
  useEffect(() => {
    const previous = document.title;
    document.title = `${copy.title} · StudyWAM`;
    return () => { document.title = previous; };
  }, []);
  return (
    <article className="help-page">
      <header className="help-intro paper-sheet">
        <PencilFrame />
        <p className="help-kicker">{copy.kicker}</p>
        <h1>{copy.title}</h1>
        <p>{copy.intro}</p>
        <Link className="msc-btn msc-btn-ghost" to={signedIn ? "/account" : "/"}>{signedIn ? copy.account : copy.login}</Link>
      </header>
      <nav className="help-contents" aria-label={copy.contents}>
        {SECTION_IDS.map(id => <a key={id} href={`#help-${id}`}>{copy.sections[id].title}</a>)}
        <a href="#help-faq">{copy.faqTitle}</a>
        <a href="#help-feedback">{copy.feedback}</a>
      </nav>
      <div className="help-sections paper-notebook">
        {SECTION_IDS.map(id => (
          <section key={id} id={`help-${id}`} aria-labelledby={`help-title-${id}`}>
            <h2 id={`help-title-${id}`}>{copy.sections[id].title}</h2>
            {copy.sections[id].paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
            {signedIn && id === "data" && <Link to="/backup">{copy.actions.backup}</Link>}
            {signedIn && id === "memory" && <Link to="/memory">{copy.actions.memory}</Link>}
            {signedIn && (id === "teacherTeammates" || id === "multiplayer") && <Link to="/teammates">{copy.actions.teammates}</Link>}
            {signedIn && id === "plans" && <Link to="/account">{copy.actions.subscription}</Link>}
            {signedIn && id === "platforms" && <a href="/account?studywam-connections=1">{copy.actions.connections}</a>}
          </section>
        ))}
        <section id="help-faq" aria-labelledby="help-faq-title">
          <h2 id="help-faq-title">{copy.faqTitle}</h2>
          {copy.faqs.map((faq, index) => <details key={index}><summary>{faq.question}</summary><p>{faq.answer}</p></details>)}
        </section>
        <section id="help-feedback" aria-labelledby="help-feedback-title">
          <h2 id="help-feedback-title">{copy.feedback}</h2>
          <p>{copy.feedbackNote}</p>
          <Link to="/settings#feedback">{copy.feedbackAction}</Link>
        </section>
      </div>
    </article>
  );
}
