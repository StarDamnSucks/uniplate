/**
 * @file 登录日志写入器
 *
 * 认证域只上报事件，User-Agent 解析、IP 归属地补全与落库字段都由日志域
 * 统一维护，保证登录日志只有一套写入实现和一套字段口径。
 * 落库走后台可靠投递：认证请求只入队，不等待数据库；失败自动重试，
 * 重试耗尽后计入丢失指标并记录错误日志，不能改变认证结果。
 */
import { Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import {
  LogDispatcher,
  PrismaService,
  type LogDeliveryStats,
} from "@uniplate/server-core";
import { parseUserAgent } from "./user-agent";
import { getStaticIpLocation, lookupIpLocation } from "./ip-location";

/** 登录日志事件（认证域传入，与持久化字段解耦） */
export interface LoginLogEvent {
  /** 登录用户名（失败时也记录，可能是未注册的用户名） */
  username: string;
  /** 客户端 IP */
  ip?: string | undefined;
  /** 登录状态：1 成功、0 失败（与 sys_login_info.status 一致） */
  status?: number;
  /** 结果说明（成功时为空） */
  msg?: string;
  /** 原始 User-Agent，由日志域解析成浏览器/系统摘要 */
  userAgent?: string | undefined;
}

/** 登录日志投递的进程内累计统计（进程重启后清零） */
export type LoginLogStats = LogDeliveryStats;

/**
 * 全局共享的登录日志投递统计
 *
 * 写入器由 Nest 在 system-core 实例化，指标服务在 admin-api 读取，
 * 因此用模块级对象共享（与 OPERATION_LOG_STATS 同一模式）。
 */
export const LOGIN_LOG_STATS: LoginLogStats = {
  written: 0,
  retries: 0,
  deadLettered: 0,
  lost: 0,
  pending: 0,
};

/** 入队时冻结的事件快照，避免调用方后续修改影响后台写入 */
interface LoginLogPayload {
  event: LoginLogEvent;
  loginTime: Date;
}

/**
 * 登录日志写入器
 *
 * 唯一的 sys_login_info 写入入口；查询/清理仍由 SysLogService 与
 * LogRetentionService 负责。
 */
@Injectable()
export class LoginLogWriter implements OnApplicationShutdown {
  private readonly logger = new Logger(LoginLogWriter.name);
  private readonly dispatcher: LogDispatcher<LoginLogPayload>;

  constructor(private readonly prisma: PrismaService) {
    this.dispatcher = new LogDispatcher<LoginLogPayload>(
      {
        write: (payload) => this.writeLoginLog(payload),
      },
      {
        label: "登录日志",
        stats: LOGIN_LOG_STATS,
      },
    );
  }

  /**
   * 记录一条登录日志
   *
   * 只同步入队并立即返回，不等待数据库、User-Agent 解析或 Geo 查询；
   * 入队后的写入失败由投递器重试并累计到 {@link LOGIN_LOG_STATS}。
   * 任何异常都在投递器内处理，不向认证流程抛出。
   *
   * @param event - 认证域上报的登录事件
   */
  record(event: LoginLogEvent): void {
    void this.dispatcher.enqueue({
      event: { ...event },
      loginTime: new Date(),
    });
  }

  /**
   * 等待已入队的登录日志完成有限重试
   *
   * 由入口层在停止接收请求后、释放 Prisma 连接前调用。
   */
  async drain(): Promise<void> {
    await this.dispatcher.drain();
  }

  /** 应用关闭钩子：保留兼容能力，确保独立关闭时也会等待登录日志排空 */
  async onApplicationShutdown(): Promise<void> {
    await this.drain();
  }

  /**
   * 后台写入单条登录日志
   *
   * 先写入基础字段，公网 IP 且配置了 Geo API 时再异步补全归属地；
   * 写入失败时告警并向上抛出，让投递器执行重试。
   *
   * @param payload - 入队时冻结的事件与登录时间
   */
  private async writeLoginLog(payload: LoginLogPayload): Promise<void> {
    const { event, loginTime } = payload;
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
          loginTime,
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
      throw error;
    }
  }
}
