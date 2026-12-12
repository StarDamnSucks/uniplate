import { E2E_API_URL } from "../shared/e2e-env";

/** 安全测试直连 API，避免 Vite 代理改变响应头/状态码 */
export const API_BASE_URL = E2E_API_URL;
