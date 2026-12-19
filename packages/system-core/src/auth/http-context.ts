/**
 * @file 认证 HTTP 上下文最小接口
 *
 * system-core 属于业务层，不应直接依赖 Express 类型。这里只声明认证逻辑
 * 真正读取的请求/响应字段；admin-api 作为 HTTP 入口，把 Express 的
 * Request/Response 直接传入即可（结构兼容，无需额外适配器）。
 */

/** 请求头（与 Express 的 IncomingHttpHeaders 结构兼容） */
export type HttpHeaders = Record<string, string | string[] | undefined>;

/** 认证逻辑需要的最小请求接口 */
export interface HttpRequestLike {
  /** 请求头 */
  headers: HttpHeaders;
  /** cookie-parser 解析后的 Cookie */
  cookies?: Record<string, string | undefined> | undefined;
  /** 是否 HTTPS（Express 依据 trust proxy 计算） */
  secure?: boolean | undefined;
  /** 客户端 IP（Express 依据 trust proxy 计算） */
  ip?: string | undefined;
  /** 底层连接，无 ip 时回退 remoteAddress */
  socket?: { remoteAddress?: string | undefined } | undefined;
}

/** 只关心协议是否安全的最小请求 */
export type SecureRequest = Pick<HttpRequestLike, "secure">;

/** Cookie 选项的最小集合（Express CookieOptions 的子集） */
export interface HttpCookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "lax" | "strict" | "none" | boolean;
  maxAge?: number;
  path?: string;
}

/** 认证逻辑需要的最小响应接口 */
export interface HttpResponseLike {
  cookie(name: string, value: string, options: HttpCookieOptions): void;
  clearCookie(name: string, options?: HttpCookieOptions): void;
}
