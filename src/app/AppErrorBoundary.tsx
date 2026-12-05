import { Component, type ErrorInfo, type ReactNode } from "react";
import { shellCopy } from "../copy/shell.ts";
import { RootShellMarker } from "./rootFlags.ts";

type Props = { children: ReactNode };
type State = { failed: boolean };

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[app] render failed", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="auth-loading-page">
        <RootShellMarker shell="auth-loading" />
        <div>
          <p>{shellCopy.pageFailed}</p>
          <button type="button" className="msc-btn msc-btn-primary" onClick={() => window.location.reload()}>
            {shellCopy.reload}
          </button>
        </div>
      </main>
    );
  }
}
