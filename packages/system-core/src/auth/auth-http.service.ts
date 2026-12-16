/**
 * @file 认证 HTTP 工具服务
 *
 * 负责从 HTTP 请求对象中提取认证相关的值（Cookie、Header），
 * 并在 Response 上设置/清除认证 Cookie。
 *
 * 职责分离：将 HTTP 对象操作从 AuthService 中剥离，使 AuthService
 * 专注于纯业务逻辑，不依赖 HTTP 传输层。
 *
 * 所有方法均为纯数据提取，不含业务校验逻辑。
 */

import { Injectable } from "@nestjs/common";
import { getClientIp } from "@uniplate/server-core";
import { getAuthCookieConfig } from "./set-auth-cookies";
import { extractBearerToken } from "./bearer-token";
import type { HttpRequestLike } from "./http-context";

/** Refresh 令牌所需的 HTTP 参数 */
export interface RefreshParams {
  /** HttpOnly Cookie 中的 Refresh Token */
  refreshToken: string;
  /** Cookie 中的 CSRF Token */
  csrfToken: string;
  /** 请求头中的 CSRF Token */
  csrfHeader: string;
  /** 客户端 IP（可选，用于复用告警的审计日志） */
  ip?: string;
  /** 客户端 User-Agent（可选，用于复用告警的审计日志） */
  userAgent?: string;
}

/** 登出所需的 HTTP 参数 */
export interface LogoutParams {
  /** Authorization 头中的 Bearer Token（去除 "Bearer " 前缀） */
  accessToken: string | undefined;
  /** HttpOnly Cookie 中的 Refresh Token，用于清理对应会话的 CSRF key */
  refreshToken: string | undefined;
}

/**
 * 认证 HTTP 工具服务
 *
 * 在 Controller 层使用，提取 HTTP 请求中的认证相关值，
 * 将纯数据传递给 AuthService 处理。
 */
@Injectable()
export class AuthHttpService {
  /**
   * 从请求中提取刷新令牌所需的参数
   *
   * @param req - HTTP 请求对象（admin-api 传入 Express Request）
   * @returns 刷新令牌参数对象
   * @throws 如果缺少必要参数则由调用方处理
   */
  extractRefreshParams(req: HttpRequestLike): RefreshParams {
    // Cookie 名随 Secure 变化（生产带 __Host- 前缀），读写必须用同一套规则
    const names = getAuthCookieConfig(req);
    const refreshToken = req.cookies?.[names.refreshToken] ?? "";
    const csrfToken = req.cookies?.[names.csrfToken] ?? "";
    const csrfHeader = (req.headers["x-csrf-token"] as string) ?? "";
    return {
      refreshToken,
      csrfToken,
      csrfHeader,
      ip: this.extractClientIp(req),
      userAgent: (req.headers["user-agent"] as string) || "",
    };
  }

  /**
   * 从请求中提取登出所需的参数
   *
   * @param req - HTTP 请求对象（admin-api 传入 Express Request）
   * @returns 登出参数对象
   */
  extractLogoutParams(req: HttpRequestLike): LogoutParams {
    // 与 passport-jwt 的提取器保持一致（scheme 大小写不敏感），
    // 避免 `bearer <token>` 通过认证却未加入黑名单。
    const accessToken = extractBearerToken(req) ?? undefined;
    const { refreshToken: refreshCookie } = getAuthCookieConfig(req);
    const refreshToken = req.cookies?.[refreshCookie] || undefined;
    return { accessToken, refreshToken };
  }

  /**
   * 从请求中提取客户端 IP
   *
   * 依赖 Express 的 `trust proxy` 配置：只有受信代理写入的
   * X-Forwarded-For 才会被采纳，避免客户端伪造来源 IP。
   *
   * @param req - HTTP 请求对象（admin-api 传入 Express Request）
   * @returns 客户端 IP 地址
   */
  extractClientIp(req: HttpRequestLike): string {
    return getClientIp(req);
  }
}
