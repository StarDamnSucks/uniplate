/**
 * @file Vite 第三方依赖分块规则测试
 */
import { describe, expect, it } from "vitest";

import { manualChunkName } from "../vite.config";

/** 构造 pnpm 嵌套 node_modules 路径 */
const pnpmPath = (packageDir: string, file: string): string =>
  `/repo/node_modules/.pnpm/${packageDir}/node_modules/${file}`;

describe("manualChunkName", () => {
  it.each([
    [
      "React 运行时",
      pnpmPath("react@19.3.1", "react/cjs/react.production.js"),
      "vendor-react",
    ],
    [
      "React 路由本体",
      pnpmPath(
        "react-router@7.18.5",
        "react-router/dist/development/index.mjs",
      ),
      "vendor-react",
    ],
    [
      "Radix scoped 包",
      pnpmPath(
        "@radix-ui+react-slot@1.2.4",
        "@radix-ui/react-slot/dist/index.mjs",
      ),
      "vendor-ui",
    ],
    [
      "Radix 传递依赖",
      pnpmPath(
        "react-remove-scroll@2.7.2",
        "react-remove-scroll/dist/index.js",
      ),
      "vendor-ui",
    ],
    [
      "TanStack 独立懒加载",
      pnpmPath(
        "@tanstack+table-core@8.21.3",
        "@tanstack/table-core/build/lib/index.mjs",
      ),
      "vendor-tanstack",
    ],
    [
      "cmdk 独立懒加载",
      pnpmPath("cmdk@1.1.1", "cmdk/dist/index.mjs"),
      "vendor-cmdk",
    ],
    [
      "HTTP 与会话状态",
      pnpmPath("axios@1.21.0", "axios/index.js"),
      "vendor-data",
    ],
    [
      "Zustand 状态库",
      pnpmPath("zustand@5.0.16", "zustand/esm/index.mjs"),
      "vendor-data",
    ],
    [
      "Web Vitals 性能采集",
      pnpmPath("web-vitals@6.2.3", "web-vitals/dist/web-vitals.js"),
      "vendor-data",
    ],
    ["表单与校验", pnpmPath("zod@4.6.7", "zod/index.js"), "vendor-form"],
    [
      "react-hook-form 不命中 React 前缀",
      pnpmPath("react-hook-form@7.91.0", "react-hook-form/dist/index.esm.mjs"),
      "vendor-form",
    ],
  ])("%s 归入预期 chunk", (_label, id, expected) => {
    expect(manualChunkName(id)).toBe(expected);
  });

  it("兼容 Windows 路径分隔符", () => {
    expect(
      manualChunkName(
        "C:\\repo\\node_modules\\.pnpm\\react@19.3.1\\node_modules\\react\\index.js",
      ),
    ).toBe("vendor-react");
  });

  it("未分组依赖与业务源码返回 undefined", () => {
    expect(
      manualChunkName(pnpmPath("some-other-package@1.0.0", "index.js")),
    ).toBeUndefined();
    expect(
      manualChunkName("/repo/apps/admin-web/src/main.tsx"),
    ).toBeUndefined();
    expect(
      manualChunkName("/repo/apps/admin-web/src/node_modules-like.ts"),
    ).toBeUndefined();
  });

  it("scoped 前缀只匹配同一作用域", () => {
    expect(
      manualChunkName(
        pnpmPath("@radix-ui2+fake@1.0.0", "@radix-ui2/fake/index.js"),
      ),
    ).toBeUndefined();
  });
});
