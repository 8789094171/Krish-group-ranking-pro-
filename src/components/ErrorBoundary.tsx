import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary] Uncaught UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#050a18] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-sky-500/25 bg-[#0b132b] p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-300 text-lg font-bold">
              !
            </div>
            <div>
              <h1 className="text-lg font-semibold text-white">Something went wrong</h1>
              <p className="text-xs text-slate-400">KRISH GROUP RANKING PRO recovered safely.</p>
            </div>
          </div>

          <p className="text-sm text-slate-300 break-words rounded-lg bg-[#050a18]/70 border border-slate-800 px-3 py-2">
            {this.state.message}
          </p>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2.5 transition-colors cursor-pointer"
            >
              Reload App
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="rounded-xl border border-slate-700 hover:border-slate-500 text-slate-200 font-medium text-sm px-4 py-2.5 transition-colors cursor-pointer"
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
