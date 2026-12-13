import * as React from "react";

/**
 * 通用响应式媒体查询 Hook
 * SSR 安全：服务端返回 false，客户端 mount 后更新
 *
 * @param query - CSS media query 字符串 (如 "(max-width: 767px)")
 * @param defaultMatch - SSR 阶段的默认值，默认为 false
 * @returns 当前是否匹配给定的 media query
 *
 * @example
 * const isMobile = useMediaQuery("(max-width: 767px)");
 * const isLargeScreen = useMediaQuery("(min-width: 1024px)");
 */
export function useMediaQuery(query: string, defaultMatch = false): boolean {
  const [matches, setMatches] = React.useState(defaultMatch);

  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);

    const onChange = (e: MediaQueryListEvent) => {
      setMatches(e.matches);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}
