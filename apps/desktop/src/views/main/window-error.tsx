import { Component, type ReactNode } from "react";
import { message } from "./handlers";

export const WindowError = ({ onReload }: { onReload: () => void }) => (
  <main role="alert">
    <h1>ummea couldn't show this window</h1>
    <p>Your projects are saved. Reload the window to carry on.</p>
    <button type="button" onClick={onReload}>
      Reload window
    </button>
  </main>
);

type Props = { onError: (error: string) => void; onReload: () => void; children: ReactNode };

export class WindowErrorBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError(message(error));
  }

  override render() {
    return this.state.failed ? <WindowError onReload={this.props.onReload} /> : this.props.children;
  }
}
