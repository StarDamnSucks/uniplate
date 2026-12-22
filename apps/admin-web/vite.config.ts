import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

/**
 * 从模块绝对路径解析实际 npm 包名（兼容 pnpm 的 .pnpm 嵌套路径）
 *
 * @param {string} id - Vite/Rolldown 传入的模块路径
 * @returns {string | undefined} 包名；非 node_modules 模块返回 undefined
 */
function packageNameOf(id: string): string | undefined {
  const normalized = id.replaceAll("\\", "/");
  const marker = "/node_modules/";
  const index = normalized.lastIndexOf(marker);
  if (index < 0) return undefined;
  const [first, second] = normalized.slice(index + marker.length).split("/");
  if (!first || first.startsWith(".")) return undefined;
  return first.startsWith("@") ? `${first}/${second ?? ""}` : first;
}

/**
 * 第三方依赖分块表：key 为 chunk 名，value 为精确包名或 scoped 作用域前缀
 *
 * 每个包只按加载时机归入一个 chunk，避免被自动分块随机
 * 混进业务 chunk（例如 react-router 落进 button、axios 落进 auth-provider）。
 */
const VENDOR_CHUNKS: ReadonlyArray<readonly [string, readonly string[]]> = [
  [
    "vendor-react",
    ["react", "react-dom", "react-router", "react-router-dom", "scheduler"],
  ],
  [
    "vendor-ui",
    [
      "radix-ui",
      "@radix-ui",
      "@floating-ui",
      "react-remove-scroll",
      "react-remove-scroll-bar",
      "react-style-singleton",
      "use-sidecar",
      "use-callback-ref",
      "aria-hidden",
      "get-nonce",
      "tslib",
      "sonner",
      "lucide-react",
      "tailwind-merge",
      "clsx",
      "class-variance-authority",
    ],
  ],
  ["vendor-cmdk", ["cmdk"]],
  // 请求层、会话状态与性能采集都在首屏初始化，合并为数据层 chunk，避免拆出额外请求
  ["vendor-data", ["axios", "zustand", "web-vitals"]],
  ["vendor-form", ["react-hook-form", "@hookform/resolvers", "zod"]],
  ["vendor-tanstack", ["@tanstack"]],
];

/**
 * 判断包名是否命中分组项（scoped 前缀按作用域整组匹配）
 *
 * @param {string} packageName - 解析出的 npm 包名
 * @param {string} matcher - 精确包名或 scoped 作用域名
 * @returns {boolean}
 */
function matchesPackage(packageName: string, matcher: string): boolean {
  return (
    packageName === matcher ||
    (matcher.startsWith("@") && packageName.startsWith(`${matcher}/`))
  );
}

/**
 * 为第三方模块选择稳定的 vendor chunk 名
 *
 * @param {string} id - 模块路径
 * @returns {string | undefined} vendor chunk 名；非第三方或未分组返回 undefined
 */
export function manualChunkName(id: string): string | undefined {
  const packageName = packageNameOf(id);
  if (!packageName) return undefined;
  for (const [chunkName, matchers] of VENDOR_CHUNKS) {
    if (matchers.some((matcher) => matchesPackage(packageName, matcher))) {
      return chunkName;
    }
  }
  return undefined;
}

/** 开发服务器端口，可由 E2E 等场景覆盖，避免与并行任务冲突 */
const webPort = Number(process.env["VITE_PORT"]) || 8081;

/** 开发代理目标，可由 E2E 等场景覆盖 */
const apiProxyTarget =
  process.env["VITE_API_PROXY_TARGET"] || "http://localhost:8080";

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
      rolldownOptions: {
        output: {
          // Vite 8 的 manualChunks 兼容层默认递归抓取依赖，跨包分组时容易把
          // 懒加载依赖（如 cmdk 的 React/Radix）提前卷进首屏；这里用原生
          // codeSplitting 关闭依赖递归，只按模块自身包名精确归组。
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                name: (id) => manualChunkName(id),
                test: /node_modules[\\/]/,
              },
            ],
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
