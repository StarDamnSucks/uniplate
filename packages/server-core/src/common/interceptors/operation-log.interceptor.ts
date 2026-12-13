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
import { CurrentUser } from "../types/current-user";
import { getClientIp } from "../utils/get-client-ip";
import { buildOperationLogData } from "../utils/operation-log-builder";
import {
  OPERATION_LOG_WRITER,
  type OperationLogWriter,
} from "../interfaces/operation-log-writer";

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

  /** 未完成的日志写入，进程关闭时等待落地 */
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(
    @Inject(Reflector) private reflector: Reflector,
    @Inject(OPERATION_LOG_WRITER) private writer: OperationLogWriter,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const bizLogOptions = this.reflector.getAllAndOverride<BizLogOptions>(
      BIZ_LOG_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!bizLogOptions) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest();
    const { method, url, body, user } = request;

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
          this.trackLogWrite(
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
          this.trackLogWrite(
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
   * 跟踪日志写入 Promise，确保关闭时等待落库
   */
  private trackLogWrite(promise: Promise<void>): void {
    const tracked = promise.catch((err) =>
      this.logger.error("操作日志写入失败", err),
    );
    this.pendingWrites.add(tracked);
    void tracked.finally(() => this.pendingWrites.delete(tracked));
  }

  /** 应用关闭时等待所有未完成的日志写入 */
  async onApplicationShutdown(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.allSettled([...this.pendingWrites]);
  }

  /**
   * 保存操作日志到数据库（fire-and-forget）
   *
   * 日志数据构建委托给 operation-log-builder 纯函数，
   * 部门名称通过 OperationLogWriter 查询后传入 builder。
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
              deptId: params.user.deptId ?? undefined,
            }
          : undefined,
      });
      await this.writer.write(data);
    } catch (err) {
      this.logger.error("操作日志保存失败", (err as Error).message);
    }
  }

  /**
   * 获取真实客户端 IP 地址
   */
  private getRealIp(request: Request): string {
    return getClientIp(request);
  }
}
