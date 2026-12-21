import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
  /** 自定义 fallback UI */
  fallback?: ReactNode;
  /** page：整页错误；content：内容区错误（保留侧栏/页头） */
  variant?: "page" | "content";
}

interface State {
  hasError: boolean;
  error: Error | null;
  isChunkError: boolean;
}

/** 识别懒加载 chunk 失效错误（发版后旧资源 404） */
function isChunkLoadError(error: Error): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk .* failed/i.test(
    error.message,
  );
}

// 模块级导航回调（ErrorBoundary 是 class 组件，无法直接使用 React Router hooks）
let navigateCallback: ((path: string) => void) | null = null;

/**
 * 注册导航回调（由 ErrorBoundaryProvider 在 app.tsx 中注入）
 * 避免使用 window.location.href 导致整页刷新丢失 SPA 状态
 */
export function setErrorBoundaryNavigate(cb: (path: string) => void) {
  navigateCallback = cb;
}

/**
 * 全局错误边界 — 捕获子组件渲染异常，防止整个应用白屏
 */
export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
      isChunkError: isChunkLoadError(error),
    };
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    if (import.meta.env.DEV) {
      console.error("[ErrorBoundary] Caught error:", error, errorInfo);
    }
  }

  private handleReset = () => {
    // 重置错误状态，让 React 重新渲染子组件
    // 如果错误仍然存在，ErrorBoundary 会再次捕获
    this.setState({ hasError: false, error: null, isChunkError: false });
  };

  private handleReload = () => {
    window.location.reload();
  };

  private handleGoHome = () => {
    this.setState({ hasError: false, error: null, isChunkError: false });
    // 优先使用 SPA 导航回调，回退到 window.location.href
    if (navigateCallback) {
      navigateCallback("/");
    } else {
      window.location.href = "/";
    }
  };

  override render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const isContent = this.props.variant === "content";
      return (
        <div
          className={
            isContent
              ? "flex min-h-60 flex-col items-center justify-center gap-4 p-8 text-center"
              : "flex h-dvh flex-col items-center justify-center gap-4 p-8 text-center"
          }
        >
          <div className="space-y-2">
            <h1
              className={
                isContent
                  ? "text-lg font-semibold tracking-tight"
                  : "text-2xl font-bold tracking-tight"
              }
            >
              {this.state.isChunkError ? "页面资源加载失败" : "页面出错了"}
            </h1>
            <p className="text-muted-foreground text-sm">
              {this.state.isChunkError
                ? "新版本发布后旧资源可能已失效，请刷新页面后重试。"
                : "抱歉，页面渲染时发生了异常。请尝试刷新页面或返回首页。"}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            {!this.state.isChunkError && (
              <Button variant="outline" onClick={this.handleReset}>
                重试
              </Button>
            )}
            <Button
              variant={this.state.isChunkError ? "default" : "outline"}
              onClick={this.handleReload}
            >
              刷新页面
            </Button>
            <Button variant="ghost" onClick={this.handleGoHome}>
              返回首页
            </Button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
