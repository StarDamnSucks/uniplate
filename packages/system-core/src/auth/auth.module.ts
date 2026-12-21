/**
 * @file 认证模块
 *
 * 配置 Passport 和 JWT 策略，注册认证相关的控制器和服务。
 * 遵循单一职责原则，将认证逻辑拆分为：
 * - AuthService（编排层）
 * - AuthTokenService（令牌管理）
 * - AuthSecurityService（安全校验）
 * - AuthUserService（用户查询与凭据维护）
 * - AuthHttpService（HTTP 工具）
 *
 * JWT 配置：
 * - 密钥：从环境变量 JWT_SECRET 读取，无默认值；缺失或为 'dev-secret' 时启动失败
 * - Access Token 有效期：15 分钟
 */

import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { ServerCoreModule } from "@uniplate/server-core";
import { AuthService } from "./auth.service";
import { AuthTokenService } from "./auth-token.service";
import { AuthTokenBlacklistService } from "./auth-token-blacklist.service";
import { AuthTokenRotationService } from "./auth-token-rotation.service";
import { AuthSecurityService } from "./auth-security.service";
import { AuthUserService } from "./auth-user.service";
import { AuthHttpService } from "./auth-http.service";
import { PrivacyConsentService } from "./privacy-consent.service";
import { JwtStrategy } from "./jwt.strategy";
import { ThrottlerIdentityService } from "./throttler-identity.service";
import { SysUserModule } from "../user/sys-user.module";
import { RbacModule } from "../rbac/rbac.module";
import { SysLogModule } from "../log/sys-log.module";
import {
  getJwtSecret,
  JWT_ALGORITHM,
  JWT_AUDIENCE,
  JWT_ISSUER,
} from "./jwt-config";

@Module({
  imports: [
    ServerCoreModule, // Prisma / Redis（PrismaService、AuthTokenBlacklistService 等依赖）
    PassportModule, // Passport 身份验证框架
    SysUserModule, // AuthUserService 注销账号时需要删除用户角色关联
    RbacModule, // 权限缓存失效
    SysLogModule, // AuthService 记录登录日志（LoginLogWriter）
    // 使用异步工厂，避免 esbuild 在 dotenv 加载前就读取 JWT 密钥
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: getJwtSecret(), // JWT 签名密钥
        signOptions: {
          expiresIn: "15m",
          algorithm: JWT_ALGORITHM,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
        verifyOptions: {
          algorithms: [JWT_ALGORITHM],
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
      }),
    }),
  ],
  providers: [
    AuthService,
    AuthTokenService,
    AuthTokenBlacklistService,
    AuthTokenRotationService,
    AuthSecurityService,
    AuthUserService,
    AuthHttpService,
    PrivacyConsentService,
    JwtStrategy,
    ThrottlerIdentityService,
  ],
  exports: [AuthService, AuthHttpService, ThrottlerIdentityService],
})
export class AuthModule {}
