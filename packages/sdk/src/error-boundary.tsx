"use client";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { PulsoContext } from "./context.js";
import type { AnyPulsoClient, CaptureOptions } from "./types.js";

interface BoundaryProps {
  /** The client that reports. Defaults to the one of the nearest `PulsoProvider`. */
  client?: Pick<AnyPulsoClient, "captureException">;
  children?: ReactNode;
  fallback?: ReactNode | ((args: { error: unknown; reset: () => void }) => ReactNode);
  captureOptions?: CaptureOptions;
}

/** Report render errors with the React component stack. */
export class PulsoErrorBoundary extends Component<BoundaryProps, { failed: boolean; error: unknown }> {
  static override contextType = PulsoContext;
  declare context: AnyPulsoClient | null;
  override state = { failed: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    (this.props.client ?? this.context)?.captureException(error, {
      ...this.props.captureOptions,
      handled: false,
      extra: { ...this.props.captureOptions?.extra, componentStack: info.componentStack },
      tags: { mechanism: "ErrorBoundary", ...this.props.captureOptions?.tags },
    });
  }

  reset = () => this.setState({ failed: false, error: undefined });

  override render() {
    if (this.state.failed) {
      const { fallback } = this.props;
      if (typeof fallback === "function") return fallback({ error: this.state.error, reset: this.reset });
      return fallback ?? null;
    }
    return this.props.children;
  }
}
