/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API 基础路径；未配置时回退为 /api */
  readonly VITE_API_BASE_URL?: string | undefined;
}

declare module "*.css" {
  const css: string;
  export default css;
}
