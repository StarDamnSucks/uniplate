/**
 * @file 认证控制器
 *
 * 提供认证相关 HTTP 接口：
 * - POST /auth/login  用户登录
 * - POST /auth/refresh 刷新令牌
 * - POST /auth/logout 用户登出
 */

import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  Res,
  HttpCode,
  ForbiddenException,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
} from "@nestjs/swagger";
import { Request, Response } from "express";
import { Throttle } from "@nestjs/throttler";
import { isTrustedRequestOrigin } from "@/config/cors";
import {
  type AuthenticatedRequest,
  BizLog,
  SuccessResponseDto,
} from "@uniplate/server-core";
import {
  AuthHttpService,
  AuthService,
  AccountDataExportDto,
  clearAuthCookies,
  CurrentUserResponseDto,
  ChangePasswordDto,
  DeleteAccountDto,
  LoginDto,
  LoginResponseDto,
  Public,
  RequirePermissions,
  setAuthCookies,
  UnlockAccountDto,
  UnlockAccountResponseDto,
} from "@uniplate/system-core";

@ApiTags("认证")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authHttp: AuthHttpService,
  ) {}

  /**
   * 校验浏览器来源（登录/刷新/登出 CSRF 防护）
   *
   * 登录/刷新是 @Public 接口，没有 CSRF token；攻击者页面可自动提交表单
   * 把受害者登录进攻击者账号。登出同样拒绝跨站强制登出。浏览器跨站 POST
   * 会带 Origin，这里要求它必须命中 CORS_ORIGIN；非浏览器客户端（无 Origin）
   * 不受影响。
   */
  private assertTrustedOrigin(req: Request): void {
    const origin = req.headers.origin;
    if (!origin) return;
    // 与 main.ts 的 CORS 配置共用同一份来源列表：直接读 process.env 会漏掉
    // env.ts 的默认值，未显式配置时把校验静默关闭。
    // 同源不再只比较 Host：必须命中显式配置的来源（非生产环境允许回环地址），
    // 否则任意 Host 的页面都能绕过 CORS_ORIGIN 白名单。
    if (
      !isTrustedRequestOrigin(
        origin,
        req.headers.host,
        process.env["CORS_ORIGIN"],
      )
    ) {
      throw new ForbiddenException("请求来源不被允许");
    }
  }

  /**
   * 用户登录接口
   *
   * @param dto - 登录凭证（用户名 + 密码）
   * @param req - Express 请求对象（用于获取客户端 IP）
   * @param res - Express 响应对象（passthrough 模式，用于设置 Cookie）
   * @returns 包含 accessToken 的响应
   */
  @Post("login")
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({ summary: "登录" })
  @ApiOkResponse({ type: LoginResponseDto, description: "登录成功" })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponseDto> {
    this.assertTrustedOrigin(req);
    const ip = this.authHttp.extractClientIp(req);
    const userAgent = (req.headers["user-agent"] as string) || "";
    const result = await this.authService.login(
      dto.username,
      dto.password,
      ip,
      userAgent,
    );
    // 在服务成功返回后设置 Cookie，避免异常导致空响应体
    setAuthCookies(res, result.refreshToken, result.csrfToken, req);
    return {
      accessToken: result.accessToken,
      csrfToken: result.csrfToken,
      mustChangePassword: result.mustChangePassword,
    };
  }

  /**
   * 刷新令牌接口
   *
   * 从 Cookie 中读取 Refresh Token 和 CSRF Token，
   * 校验通过后签发新的 Access Token
   *
   * @param req - Express 请求对象
   * @param res - Express 响应对象
   * @returns 包含新 accessToken 的响应
   */
  @Post("refresh")
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({ summary: "刷新令牌" })
  @ApiOkResponse({ type: LoginResponseDto, description: "刷新成功" })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponseDto> {
    this.assertTrustedOrigin(req);
    const params = this.authHttp.extractRefreshParams(req);
    const result = await this.authService.refresh(params);
    // 在服务成功返回后设置 Cookie，避免异常导致空响应体
    setAuthCookies(res, result.refreshToken, result.csrfToken, req);
    return {
      accessToken: result.accessToken,
      csrfToken: result.csrfToken,
      mustChangePassword: result.mustChangePassword,
    };
  }

  /**
   * 获取当前用户信息
   *
   * 从 JWT Token 中解析用户信息，返回用户基本信息、角色和权限
   * JwtAuthGuard 已保证 req.user 不为空
   *
   * @param req - Express 请求对象，包含 JWT 解析后的用户信息
   * @returns 用户信息（含角色和权限）
   */
  @Get("me")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: "获取当前用户信息" })
  @ApiOkResponse({ type: CurrentUserResponseDto })
  async getMe(
    @Req() req: AuthenticatedRequest,
  ): Promise<CurrentUserResponseDto> {
    return this.authService.getCurrentUser(req.user!.id);
  }

  /**
   * 修改当前用户密码
   *
   * 旧密码校验通过后轮换密码，并把当前 Access Token 加入黑名单，
   * 其他会话的 Refresh Token 一并失效。
   *
   * @param dto - 旧密码与新密码
   * @param req - Express 请求对象，包含当前用户与 Authorization 头
   * @returns 操作成功标识
   */
  @Post("change-password")
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "认证" })
  @HttpCode(200)
  @ApiOperation({ summary: "修改密码" })
  @ApiOkResponse({ type: SuccessResponseDto })
  async changePassword(
    @Body() dto: ChangePasswordDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const { accessToken } = this.authHttp.extractLogoutParams(
      req,
    );
    return this.authService.changePassword(
      req.user!.id,
      dto.oldPassword,
      dto.newPassword,
      accessToken,
    );
  }

  /**
   * 导出当前用户个人数据
   *
   * 返回账号资料、角色、登录与操作记录的 JSON，由前端负责下载成文件。
   */
  @Get("export-data")
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({ summary: "导出个人数据" })
  @ApiOkResponse({ type: AccountDataExportDto })
  async exportData(@Req() req: AuthenticatedRequest) {
    return this.authService.exportAccountData(req.user!.id);
  }

  /**
   * 注销当前账号
   *
   * 密码二次确认后匿名化账号并撤销全部会话；成功后清除认证 Cookie。
   */
  @Post("delete-account")
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "认证" })
  @HttpCode(200)
  @ApiOperation({ summary: "注销账号" })
  @ApiOkResponse({ type: SuccessResponseDto })
  async deleteAccount(
    @Body() dto: DeleteAccountDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken } = this.authHttp.extractLogoutParams(
      req,
    );
    const result = await this.authService.deleteAccount(
      req.user!.id,
      dto.password,
      accessToken,
    );
    clearAuthCookies(res, req);
    return result;
  }

  /**
   * 解除登录锁定（管理员）
   *
   * 账号维度锁定没有自动解锁入口；确认是定向锁号或误锁后，
   * 由持有 system:user:edit 的管理员清理失败计数。
   */
  @Post("unlock")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "认证" })
  @RequirePermissions("system:user:edit")
  @HttpCode(200)
  @ApiOperation({ summary: "解除登录锁定" })
  @ApiOkResponse({ type: UnlockAccountResponseDto })
  async unlock(
    @Body() dto: UnlockAccountDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.authService.unlockAccount(dto.username, req.user!);
  }

  /**
   * 用户登出接口
   *
   * 校验受信 Origin 后清除数据库中的 Refresh Token 和相关 Cookie。
   *
   * @param req - Express 请求对象，包含 Authorization 头与 refresh cookie
   * @param res - Express 响应对象
   * @returns 操作成功标识
   */
  @Post("logout")
  @Public()
  // 公开接口不能跳过限流：登出会撤销会话/写黑名单，匿名客户端可无限速刷
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(200)
  // 不挂 @BizLog：公开接口不会经过 JWT 守卫，OperationLogInterceptor 拿不到
  // 操作者身份，挂了也永远不会写日志；登出审计由登录日志与黑名单记录承担。
  @ApiOperation({ summary: "登出" })
  @ApiOkResponse({ type: SuccessResponseDto })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // 不要求 CSRF token，但与登录/刷新共用 Origin 校验，拒绝跨站强制登出
    this.assertTrustedOrigin(req);
    const { accessToken, refreshToken } =
      this.authHttp.extractLogoutParams(req);
    try {
      // 公开登出：即使 Access Token 已过期，也凭 Refresh Token 撤销服务端会话
      return await this.authService.logoutByRefreshToken(
        refreshToken,
        accessToken,
      );
    } finally {
      // 即使服务端撤销失败也始终清除浏览器 Cookie，
      // 避免页面刷新后凭残留 refresh cookie 静默恢复会话。
      clearAuthCookies(res, req);
    }
  }
}
