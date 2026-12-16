/**
 * @file 登录日志写入器
 *
 * 认证域只上报事件，User-Agent 解析、IP 归属地补全与落库字段都由日志域
 * 统一维护，保证登录日志只有一套写入实现和一套字段口径。
 * 写入失败只告警：登录日志是旁路审计，不能改变认证结果。
 */
import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "@uniplate/server-core";
import { parseUserAgent } from "./user-agent";
import { getStaticIpLocation, lookupIpLocation } from "./ip-location";

/** 登录日志事件（认证域传入，与持久化字段解耦） */
export interface LoginLogEvent {
  /** 登录用户名（失败时也记录，可能是未注册的用户名） */
  username: string;
  /** 客户端 IP */
  ip?: string;
  /** 登录状态：1 成功、0 失败（与 sys_login_info.status 一致） */
  status?: number;
  /** 结果说明（成功时为空） */
  msg?: string;
  /** 原始 User-Agent，由日志域解析成浏览器/系统摘要 */
  userAgent?: string;
}

/**
 * 登录日志写入器
 *
 * 唯一的 sys_login_info 写入入口；查询/清理仍由 SysLogService 与
 * LogRetentionService 负责。
 */
@Injectable()
export class LoginLogWriter {
  private readonly logger = new Logger(LoginLogWriter.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 记录一条登录日志
   *
   * 先同步写入基础字段，公网 IP 且配置了 Geo API 时再异步补全归属地，
   * 不阻塞认证响应。任何异常都在此吞掉并告警。
   *
   * @param event - 认证域上报的登录事件
   */
  async record(event: LoginLogEvent): Promise<void> {
    try {
      const parsedAgent = parseUserAgent(event.userAgent);
      const ip = event.ip ?? "";
      const staticLocation = ip ? getStaticIpLocation(ip) : "";
      const info = await this.prisma.sysLoginInfo.create({
        data: {
          username: event.username,
          ipAddress: ip,
          loginLocation: staticLocation ?? "",
          browser: parsedAgent.browser,
          operationSystem: parsedAgent.os,
          status: event.status ?? 0,
          msg: event.msg ?? "",
          loginTime: new Date(),
        },
      });

      // 公网 IP 且配置了 Geo API 时异步补全，不阻塞登录响应
      if (ip && staticLocation === null) {
        void lookupIpLocation(ip)
          .then((location) => {
            if (!location) return;
            return this.prisma.sysLoginInfo.update({
              where: { infoId: info.infoId },
              data: { loginLocation: location },
            });
          })
          .catch((error: unknown) => {
            this.logger.warn(
              "登录地点补全失败",
              error instanceof Error ? error.message : String(error),
            );
          });
      }
    } catch (error) {
      this.logger.warn(
        `登录日志写入失败（用户 ${event.username}）`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
