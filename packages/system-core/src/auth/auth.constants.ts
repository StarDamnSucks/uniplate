/**
 * @file 认证模块常量
 *
 * 统一管理认证模块使用的常量，供各服务共享。
 */

/** 单个「用户名 + IP」最大登录失败次数 */
export const MAX_LOGIN_ATTEMPTS = 10;

/** 「用户名 + IP」登录锁定窗口（秒），30 分钟 */
export const LOGIN_LOCKOUT_TTL = 1800;

/**
 * 账号维度最大登录失败次数
 *
 * 比单 IP 阈值更宽，避免攻击者用少量请求从任意 IP 锁定他人账号；
 * 同时为分布式口令喷洒提供账号级兜底。
 */
export const MAX_ACCOUNT_LOGIN_ATTEMPTS = 100;

/** 账号维度登录锁定窗口（秒），60 分钟 */
export const ACCOUNT_LOCKOUT_TTL = 3600;

/** Access Token 有效期（秒），15 分钟 */
export const ACCESS_TOKEN_TTL = 15 * 60;

/** Access Token 的 JWT 有效期表达式（必须与 ACCESS_TOKEN_TTL 一致） */
export const ACCESS_TOKEN_EXPIRES_IN = "15m";

/** Refresh Token 有效期（秒），7 天 */
export const REFRESH_TOKEN_TTL = 7 * 24 * 3600;

/**
 * 会话绝对有效期（秒），7 天
 *
 * 即使持续刷新，也不允许同一登录会话超过该时长，避免被盗 Refresh Token
 * 通过滑动续期无限延长。
 */
export const SESSION_ABSOLUTE_TTL = 7 * 24 * 3600;

/** bcrypt 哈希轮数（与数据库 seed、前端密码策略共用同一契约常量） */
export { BCRYPT_SALT_ROUNDS } from "@uniplate/contracts";
