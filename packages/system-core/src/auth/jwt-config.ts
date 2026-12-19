/**
 * @file JWT 配置
 *
 * 提供 JWT 签名密钥的统一获取方法。
 * 密钥由启动入口 main.ts 强制校验（禁止 dev-secret），
 * 此处仅做读取不做校验。
 *
 * 注意：此函数由 JwtModule.registerAsync 的工厂调用，工厂在 Nest 实例化模块时
 * 才执行，晚于 main.ts 模块作用域中的 dotenv.config()。不要改为在模块顶层
 * 直接读取并缓存环境变量：esbuild 会将 import 提升到 dotenv.config() 之前。
 */

/** JWT 固定算法，禁止 alg=none 或算法混淆 */
export const JWT_ALGORITHM = "HS256";
/** JWT 签发者，签发与校验双向固定 */
export const JWT_ISSUER = "uniplate";
/** JWT 受众，区分本系统与其他使用同一密钥的服务 */
export const JWT_AUDIENCE = "uniplate-admin";

/**
 * 获取 JWT 签名密钥
 *
 * 要求 JWT_SECRET 环境变量已设置，main.ts 中已做前置校验
 */
export function getJwtSecret(): string {
  const secret = process.env["JWT_SECRET"];
  if (!secret) {
    // 兜底防御：正常情况下不会执行到这里
    throw new Error(
      "JWT_SECRET 环境变量未设置。请创建 apps/admin-api/.env 文件并添加 JWT_SECRET。",
    );
  }
  return secret;
}
