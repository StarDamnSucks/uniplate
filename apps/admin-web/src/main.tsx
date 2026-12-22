import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { App } from "./app";
import { forceHttpsIfNeeded } from "./lib/force-https";
import { initWebVitals } from "./lib/web-vitals";
import "./globals.css";

// 只在生产构建启用真实用户性能采集，避免开发/单测噪声；
// 上报走 /api/metrics/web-vitals，后端汇总为 Prometheus 直方图。
if (import.meta.env.PROD) {
  initWebVitals();
}

// 生产构建在明文 HTTP 下先跳 HTTPS：__Host- 认证 Cookie 只在安全通道有效，
// 否则会出现「界面已登出、服务端会话仍在」的假象。
if (!forceHttpsIfNeeded()) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
}
