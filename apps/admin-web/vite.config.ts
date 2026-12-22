import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

/** 开发服务器端口，可由 E2E 等场景覆盖，避免与并行任务冲突 */
const webPort = Number(process.env.VITE_PORT) || 8081;

/** 开发代理目标，可由 E2E 等场景覆盖 */
const apiProxyTarget =
  process.env.VITE_API_PROXY_TARGET || "http://localhost:8080";

/** 与开发代理保持一致：生产构建的 preview 也把 /api 转发到 API */
const apiProxy = {
  "/api": {
    target: apiProxyTarget,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
};

/**
 * 为 Geist 拉丁子集字体注入 preload
 *
 * 字体文件带内容哈希，只有构建后才能拿到真实文件名；preload 能避免
 * 字体 CSS 解析后才开始下载造成的首屏换字（FOUT）与布局偏移。
 * 只预加载常规体 latin 子集，中文回退到系统字体，不额外预加载其他子集。
 */
function preloadLatinFonts(): Plugin {
  return {
    name: "uniplate:preload-latin-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;
        const tags = Object.keys(bundle)
          .filter((fileName) =>
            /(?:^|\/)geist(?:-mono)?-latin-wght-normal-[^/]+\.woff2$/.test(
              fileName,
            ),
          )
          .map((fileName) => ({
            tag: "link",
            attrs: {
              rel: "preload",
              href: `/${fileName}`,
              as: "font",
              type: "font/woff2",
              crossorigin: "anonymous",
            },
            injectTo: "head" as const,
          }));
        return { html, tags };
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  /** `--mode analyze` 时额外产出 gzip 尺寸的 treemap，不影响常规构建 */
  const analyze = mode === "analyze";

  return {
    plugins: [
      react(),
      preloadLatinFonts(),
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
      proxy: apiProxy,
    },
    preview: {
      port: webPort,
      strictPort: true,
      proxy: apiProxy,
    },
  };
});
