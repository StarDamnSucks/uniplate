import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

/** 开发服务器端口，可由 E2E 等场景覆盖，避免与并行任务冲突 */
const webPort = Number(process.env.VITE_PORT) || 8081;

/** 开发代理目标，可由 E2E 等场景覆盖 */
const apiProxyTarget =
  process.env.VITE_API_PROXY_TARGET || "http://localhost:8080";

export default defineConfig(({ mode }) => {
  /** `--mode analyze` 时额外产出 gzip 尺寸的 treemap，不影响常规构建 */
  const analyze = mode === "analyze";

  return {
    plugins: [
      react(),
      analyze &&
        visualizer({
          filename: "dist/stats.html",
          template: "treemap",
          gzipSize: true,
          brotliSize: false,
          open: false,
        }),
    ],
    resolve: {
      alias: loadTsconfigAliases(new URL("./tsconfig.json", import.meta.url)),
    },
    build: {
      target: "es2022",
      cssMinify: "lightningcss",
      // 首屏预算门禁按 manifest 识别路由 chunk（scripts/check-web-bundle-budget.mjs）
      manifest: true,
      rollupOptions: {
        output: {
          // Vite 8 / Rolldown 只接受函数形式的 manualChunks
          manualChunks(id) {
            if (!id.includes("node_modules")) return;
            if (
              /[\\/]node_modules[\\/](react|react-dom|react-router-dom)[\\/]/.test(
                id,
              )
            ) {
              return "vendor-react";
            }
            if (
              /[\\/]node_modules[\\/](radix-ui|@tanstack|sonner|lucide-react)[\\/]/.test(
                id,
              )
            ) {
              return "vendor-ui";
            }
          },
        },
      },
    },
    server: {
      port: webPort,
      proxy: {
        "/api": {
          target: apiProxyTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ""),
        },
      },
    },
  };
});
