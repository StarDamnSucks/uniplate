import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
  Inject,
  OnApplicationShutdown,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, tap } from "rxjs";
import { Request } from "express";
import { BIZ_LOG_KEY, BizLogOptions } from "../decorators/biz-log.decorator";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { CurrentUser } from "../types/current-user";
import { getClientIp } from "../utils/get-client-ip";
import { buildOperationLogData } from "../utils/operation-log-builder";
import {
  OPERATION_LOG_WRITER,
  type OperationLogWriter,
} from "../interfaces/operation-log-writer";
import { OperationLogDispatcher } from "../utils/operation-log-dispatcher";
import { createOperationLogSpoolFromEnv } from "../utils/operation-log-spool";

/** 拦截器内部日志参数（含 bizLogOptions 包装对象） */
interface InterceptorLogParams {
  method: string;
  url: string;
  body: Record<string, unknown>;
  user?: CurrentUser & { deptName?: string };
  ip?: string;
  startTime: number;
  data?: unknown;
  error?: unknown;
  bizLogOptions: BizLogOptions;
  status: number;
  className: string;
  handlerName: string;
}

@Injectable()
export class OperationLogInterceptor
  implements NestInterceptor, OnApplicationShutdown
{
  private readonly logger = new Logger(OperationLogInterceptor.name);

  /** 负责重试、死信与指标的操作日志投递器 */
  private readonly dispatcher: OperationLogDispatcher;

  /** 仍在构建 / 入队中的日志，进程关闭时先等它们进入投递队列 */
  private readonly pendingBuilds = new Set<Promise<void>>();

  constructor(
    @Inject(Reflector) private reflector: Reflector,
    @Inject(OPERATION_LOG_WRITER) private writer: OperationLogWriter,
  ) {
    const spool = createOperationLogSpoolFromEnv();
    this.dispatcher = new OperationLogDispatcher(writer, {
      ...(spool ? { spool } : {}),
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const bizLogOptions = this.reflector.getAllAndOverride<BizLogOptions>(
      BIZ_LOG_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!bizLogOptions) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const { method, url, user } = request;
    // 请求体在 GET 等无 body 场景下可能为 undefined，保持原始值交由 builder 处理
    const rawBody: unknown = request.body;
    const body = rawBody as Record<string, unknown>;

    // 未认证请求（如公开登出）不写操作日志：匿名客户端可无限速刷写日志表，
    // 且 userId=0 的记录对审计没有价值。
    if (!user) {
      return next.handle();
    }
    const ip = this.getRealIp(request);
    const startTime = Date.now();
    const className = context.getClass().name;
    const handlerName = context.getHandler().name;

    return next.handle().pipe(
      tap({
        next: (data) => {
          this.trackLogBuild(
            this.saveLog({
              method,
              url,
              body,
              user,
              ip,
              startTime,
              data,
              bizLogOptions,
              status: 1,
              className,
              handlerName,
            }),
          );
        },
        error: (error) => {
          this.trackLogBuild(
            this.saveLog({
              method,
              url,
              body,
              user,
              ip,
              startTime,
              error,
              bizLogOptions,
              status: 0,
              className,
              handlerName,
            }),
          );
        },
      }),
    );
  }

  /**
   * 跟踪日志构建 Promise，确保关闭时先完成入队
   */
  private trackLogBuild(promise: Promise<void>): void {
    const tracked = promise.catch((err) =>
      this.logger.error("操作日志构建失败", err),
    );
    this.pendingBuilds.add(tracked);
    void tracked.finally(() => this.pendingBuilds.delete(tracked));
  }

  /**
   * 等待所有在途日志完成构建并入队，再排空投递队列
   *
   * 先等仍在构建中的记录入队，再排空投递队列（含重试与死信写入），
   * 避免关闭时把还没写完的审计记录直接丢掉。由入口层在停止接收请求后、
   * 释放 Prisma/Redis 连接前调用。
   */
  async drain(): Promise<void> {
    if (this.pendingBuilds.size > 0) {
      await Promise.allSettled([...this.pendingBuilds]);
    }
    await this.dispatcher.drain();
  }

  /** 应用关闭钩子：保留兼容能力，确保独立关闭时也会等待日志队列排空 */
  async onApplicationShutdown(): Promise<void> {
    await this.drain();
  }

  /**
   * 构建操作日志并投入可靠投递队列
   *
   * 日志数据构建委托给 operation-log-builder 纯函数，
   * 部门名称通过 OperationLogWriter 查询后传入 builder；
   * 实际写库、重试与死信处理由 OperationLogDispatcher 负责。
   */
  private async saveLog(params: InterceptorLogParams) {
    try {
      // 在进入任何 await 之前取耗时：部门名缓存查询不应计入请求耗时
      const costTime = Math.max(0, Date.now() - params.startTime);
      let deptName = "";
      if (params.user?.deptId) {
        try {
          deptName = await this.writer.getDeptName(params.user.deptId);
        } catch {
          deptName = "";
        }
      }

      const data = buildOperationLogData({
        ...params,
        businessType: params.bizLogOptions.businessType,
        module: params.bizLogOptions.module,
        deptName,
        costTime,
        user: params.user
          ? {
              id: params.user.id,
              username: params.user.username,
              ...(params.user.deptId != null
                ? { deptId: params.user.deptId }
                : {}),
            }
          : undefined,
      });
      await this.dispatcher.enqueue(data);
    } catch (err) {
      this.logger.error("操作日志构建失败", (err as Error).message);
    }
  }

  /**
   * 获取真实客户端 IP 地址
   */
  private getRealIp(request: Request): string {
    return getClientIp(request);
  }
}
