import { Component, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

// A crash anywhere in Kitchen shows this instead of a blank white page, and
// "Try again" re-draws the page without a full reload.
export class KitchenErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // Only the error's kind and message; never household data.
    console.error("Meals crashed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto mt-10 max-w-md rounded-2xl border bg-card p-6 text-center shadow-sm" data-testid="meals-crashed">
        <AlertTriangle className="mx-auto h-8 w-8 text-amber-600" aria-hidden />
        <h2 className="mt-3 text-lg font-semibold">Something went wrong in Kitchen</h2>
        <p className="mt-1 text-sm text-muted-foreground">Your meals and lists are safe. Try again, or reload the page.</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button onClick={() => this.setState({ failed: false })}>Try again</Button>
          <Button variant="outline" onClick={() => window.location.reload()}>Reload</Button>
        </div>
      </div>
    );
  }
}
