// Catches unexpected render errors so a single broken view never blanks the whole desktop window.
import { Component, type ErrorInfo, type ReactNode } from "react";
import { copyText } from "../native";
import { Button, EmptyState } from "./kit";

interface ErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error, copied: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Masq UI error boundary caught:", error, info.componentStack);
  }

  private copyDetails = (): void => {
    const err = this.state.error;
    if (!err) return;
    const text = [err.name, err.message, err.stack ?? ""].filter(Boolean).join("\n");
    void copyText(text).then(
      () => this.setState({ copied: true }),
      () => this.setState({ copied: false }),
    );
  };

  render(): ReactNode {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    const detail = error.message || "An unexpected interface error occurred.";
    return (
      <div className="m-cant-start" role="alert">
        <div>
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Something went wrong"
            text={`${detail} Your saved data is still safe. Reload the window to continue.`}
          >
            <Button kind="primary" onClick={() => location.reload()}>
              Reload
            </Button>
            <Button kind="secondary" onClick={this.copyDetails}>
              {copied ? "Copied" : "Copy Details"}
            </Button>
          </EmptyState>
        </div>
      </div>
    );
  }
}
