import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Pause, Play, RotateCcw, SkipForward, StepForward } from "lucide-react";
import { demoCopy as copy } from "../copy/demo.ts";
import type { ThemeName } from "../theme.ts";
import WordmarkLogo from "../ui/WordmarkLogo.tsx";
import PencilDefs from "../ui/PencilDefs.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import NodeMark from "../ui/NodeMark.tsx";
import MathText from "../ui/MathText.tsx";
import ConversationScroll from "../ui/ConversationScroll.tsx";
import WorkingLineTranscript from "../ui/WorkingLineTranscript.tsx";
import PaperSolveSidebar from "../solve/PaperSolveSidebar.tsx";
import { demoRecordings } from "./recordings.ts";
import { demoMessages } from "./replay.ts";
import useDemoReplay from "./useDemoReplay.ts";
import type { DemoRecording, DemoSubject } from "./types.ts";
import "katex/dist/katex.min.css";
import "./demo.css";
import { RootShellMarker } from "../app/rootFlags.ts";

type DemoPageProps = { theme: ThemeName; onBack: () => void; onSignup: () => void };

function DemoPlayback({ recording, theme, onBack, onSignup, onSubject }: DemoPageProps & {
  recording: DemoRecording; onSubject: (subject: DemoSubject) => void;
}) {
  const replay = useDemoReplay(recording.beats.length);
  const messages = useMemo(() => demoMessages(recording, replay.visible), [recording, replay.visible]);
  const [replayRun, setReplayRun] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, []);

  return <div className="msc-app demo-app" data-theme={theme} data-demo-page
    data-demo-visible-steps={replay.visible} data-demo-total-steps={recording.beats.length} data-demo-status={replay.complete ? "complete" : replay.playing ? "playing" : "paused"}>
    <RootShellMarker shell="msc-app" theme={theme} />
    <PencilDefs />
    <header className="demo-header">
      <WordmarkLogo />
      <span className="paper-meta">{copy.sample}</span>
      <button className="paper-text-button" type="button" data-demo-back onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />{copy.backToAuth}</button>
    </header>
    <div className="demo-body">
      <aside className="demo-sidebar" aria-label={copy.subjectsLabel}>
        <p className="paper-meta">{copy.title}</p>
        <nav className="demo-subjects" aria-label={copy.subjectsLabel}>
          {demoRecordings.map(item => <button type="button" className="demo-subject" key={item.id}
            data-demo-subject={item.id} aria-current={item.id === recording.id ? "page" : undefined}
            onClick={() => onSubject(item.id)}>
            <span>{item.subject}</span><small>{item.grade}</small>
          </button>)}
        </nav>
        <p className="demo-offline">{copy.offline}</p>
      </aside>
      <main className="demo-main paper-solve-page is-active">
        <div className="demo-heading msc-session-header">
          <h1 ref={titleRef} tabIndex={-1}>{recording.title}</h1>
          <p className="paper-meta">{copy.description}</p>
        </div>
        <div className="msc-conversation-column demo-conversation">
          <ConversationScroll key={replayRun} contentKey={replay.visible}>
            <WorkingLineTranscript messages={messages} MathText={MathText} mode="solve"
              sessionId={`demo-${recording.id}`} expandedRecent={100} />
            {replay.complete && <section className="demo-completion paper-sheet" data-demo-complete aria-labelledby="demo-completed-title">
              <PencilFrame />
              <p className="paper-meta">{copy.sample}</p>
              <h2 id="demo-completed-title">{copy.completedTitle}</h2>
              <p>{copy.completedDescription}</p>
              <div className="demo-review-illustration">
                <NodeMark state="got_it" />
                <p>{copy.savedIllustration}</p>
                <p>{copy.reviewIllustration}</p>
              </div>
              <p className="paper-meta">{copy.illustrationDisclaimer}</p>
              <button className="msc-btn msc-btn-primary" type="button" data-demo-signup onClick={onSignup}>{copy.signup}</button>
            </section>}
          </ConversationScroll>
        </div>
        <PaperSolveSidebar problem={<MathText text={recording.problem} />} />
      </main>
    </div>
    <footer className="demo-controls" aria-label={copy.title}>
      <span className="paper-meta demo-progress" role="status" aria-live="off">{copy.progress(replay.visible, recording.beats.length)}</span>
      <button type="button" className="msc-btn msc-btn-ghost" data-demo-play disabled={replay.complete}
        aria-label={replay.playing ? copy.pause : copy.play} onClick={() => replay.dispatch("toggle")}>
        {replay.playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}<span>{replay.playing ? copy.pause : copy.play}</span>
      </button>
      <button type="button" className="msc-btn msc-btn-ghost" data-demo-next disabled={replay.complete} onClick={() => replay.dispatch("next")}>
        <StepForward size={18} aria-hidden="true" /><span>{copy.next}</span>
      </button>
      <button type="button" className="msc-btn msc-btn-ghost" data-demo-skip disabled={replay.complete} onClick={() => replay.dispatch("skip")}>
        <SkipForward size={18} aria-hidden="true" /><span>{copy.skip}</span>
      </button>
      <button type="button" className="msc-btn msc-btn-ghost" data-demo-restart onClick={() => {
        setReplayRun(current => current + 1);
        replay.dispatch("restart");
      }}>
        <RotateCcw size={18} aria-hidden="true" /><span>{copy.restart}</span>
      </button>
    </footer>
  </div>;
}

/** Kept outside the account runtime: no learning hooks, network or persistence. */
export default function DemoPage(props: DemoPageProps) {
  const [subject, setSubject] = useState<DemoSubject>("math");
  const recording = demoRecordings.find(item => item.id === subject)!;
  return <DemoPlayback key={subject} {...props} recording={recording} onSubject={setSubject} />;
}
