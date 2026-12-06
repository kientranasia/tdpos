import React from 'react';

type State = { hasError: boolean };
type Props = { children?: React.ReactNode };

export default class RouteErrorBoundary extends React.Component<Props, State> {
  declare readonly props: Props;
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Không thể hiển thị màn hình:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[40vh] items-center justify-center bg-slate-50 p-6">
          <div className="max-w-md rounded-xl border border-amber-200 bg-white p-6 text-center shadow-sm">
            <h1 className="text-base font-semibold text-slate-900">Không tải được màn hình</h1>
            <p className="mt-2 text-sm text-slate-600">Tải lại trang để thử mở phiên bản mới nhất.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
