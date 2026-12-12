/**
 * @file User-Agent 解析工具
 *
 * 将请求头 User-Agent 解析为浏览器与操作系统摘要，用于登录日志。
 * 字段长度按 sys_login_info 的 VarChar(200) 截断。
 */

import { UAParser } from "ua-parser-js";

/** 登录日志最大字段长度 */
const MAX_FIELD_LENGTH = 200;

/** 解析结果 */
export interface ParsedUserAgent {
  /** 浏览器名称与版本 */
  browser: string;
  /** 操作系统名称与版本 */
  os: string;
}

/**
 * 解析 User-Agent
 *
 * @param userAgent - 原始 User-Agent（缺失时返回空字符串）
 */
export function parseUserAgent(userAgent?: string | null): ParsedUserAgent {
  if (!userAgent) return { browser: "", os: "" };

  const parser = new UAParser(userAgent);
  const browserInfo = parser.getBrowser();
  const osInfo = parser.getOS();

  const join = (name?: string, version?: string): string =>
    [name, version].filter(Boolean).join(" ").slice(0, MAX_FIELD_LENGTH);

  return {
    browser: join(browserInfo.name, browserInfo.version),
    os: join(osInfo.name, osInfo.version),
  };
}
