/**
 * @file Playwright 套件共享配置
 *
 * 统一五个测试套件的 API/Web webServer 装配与通用默认值，各套件只声明差异项。
 */
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";

import {
  buildApiEnv,
  E2E_API_PORT,
  E2E_API_URL,
  E2E_WEB_PORT,
  E2E_WEB_URL,
} from "./e2e-env";
import { buildViteCommand } from "./vite-command.mjs";

/** Playwright 单个 webServer 的配置类型 */
type WebServerConfig = Extract<
  NonNullable<PlaywrightTestConfig["webServer"]>,
  { command: string }
>;

/** API webServer 可覆盖项 */
export interface ApiWebServerOptions {
  /** API 监听端口，默认读取 E2E_API_PORT */
  port?: number;
  /** 允许的跨域来源，默认使用 E2E Web 地址 */
  corsOrigin?: string;
  /** 服务启动就绪超时（毫秒），默认 90 秒 */
  timeout?: number;
  /** 是否复用已有服务，默认 false */
  reuseExistingServer?: boolean;
  /** 追加到 API 进程的环境变量（例如测试专用 METRICS_ENABLED） */
  env?: Record<string, string>;
}

/**
 * 构造启动 API 的 webServer 配置
 *
 * @param options 端口、CORS、启动超时与复用策略
 * @returns Playwright webServer 配置
 */
export function apiWebServer({
  port = E2E_API_PORT,
  corsOrigin = E2E_WEB_URL,
  timeout = 90_000,
  reuseExistingServer = false,
  env = {},
}: ApiWebServerOptions = {}): WebServerConfig {
  return {
    command: "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
    port,
    timeout,
    reuseExistingServer,
    cwd: "../../apps/admin-api",
    env: { ...buildApiEnv({ port, corsOrigin }), ...env },
  };
}

/** Web webServer 可覆盖项 */
export interface WebWebServerOptions {
  /** Vite 监听端口，默认读取 E2E_WEB_PORT */
  port?: number;
  /** Vite 代理的 API 地址，默认读取 E2E_API_URL */
  apiUrl?: string;
  /** 服务启动就绪超时（毫秒），默认 90 秒 */
  timeout?: number;
  /** 是否复用已有服务，默认 false */
  reuseExistingServer?: boolean;
}

/**
 * 构造启动前端 Vite dev server 的 webServer 配置
 *
 * @param options 端口、API 代理地址、启动超时与复用策略
 * @returns Playwright webServer 配置
 */
export function webWebServer({
  port = E2E_WEB_PORT,
  apiUrl = E2E_API_URL,
  timeout = 90_000,
  reuseExistingServer = false,
}: WebWebServerOptions = {}): WebServerConfig {
  return {
    command: buildViteCommand(),
    port,
    timeout,
    reuseExistingServer,
    cwd: "../../apps/admin-web",
    env: {
      VITE_PORT: String(port),
      VITE_API_PROXY_TARGET: apiUrl,
    },
  };
}

/**
 * 定义 Playwright 套件配置
 *
 * 默认值：`testDir: "./"`、`timeout: 90_000`、`retries: 0`、`workers: 1`、
 * `reporter: [["list"]]`、`expect.timeout: 10_000`、`use.baseURL: E2E_WEB_URL`，
 * 并同时启动 API 与 Web。传入的 `use`/`expect` 会与默认值合并，
 * 显式传入 `webServer` 时整体覆盖（如性能套件只启动 API）。
 *
 * @param config 套件差异项
 * @returns Playwright 配置
 */
export function definePlaywrightConfig(
  config: PlaywrightTestConfig = {},
): PlaywrightTestConfig {
  const { expect: expectOverrides, use: useOverrides, ...rest } = config;
  return defineConfig({
    testDir: "./",
    timeout: 90_000,
    retries: 0,
    workers: 1,
    reporter: [["list"]],
    ...rest,
    expect: {
      timeout: 10_000,
      ...expectOverrides,
    },
    use: {
      baseURL: E2E_WEB_URL,
      ...useOverrides,
    },
    webServer: rest.webServer ?? [apiWebServer(), webWebServer()],
  });
}
