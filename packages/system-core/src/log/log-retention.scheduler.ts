/**
 * @file 日志保留定时任务调度
 *
 * 只负责每日归档任务的注册/注销与关闭状态；具体归档逻辑由服务通过
 * onTick 回调提供，便于单独测试调度生命周期。
 */

import { Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { CronExpression, SchedulerRegistry } from "@nestjs/schedule";
import { CronJob } from "cron";
import { getLogEnv } from "@uniplate/server-core";

import { DEFAULT_LOG_RETENTION_TIMEZONE } from "./log-retention.constants";

export class LogRetentionScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogRetentionScheduler.name);

  /** 定时任务在 SchedulerRegistry 中的名字 */
  static readonly CRON_JOB_NAME = "log-retention";

  /** 应用是否已开始关闭：关闭后不再重试 */
  private stopped = false;

  constructor(
    /** 每次触发时执行的任务（由服务注入，指向 handleCron） */
    private readonly onTick: () => Promise<void>,
    // 单测直接实例化时没有调度器；注册定时任务只在应用运行时进行
    private readonly schedulerRegistry?: SchedulerRegistry,
  ) {}

  /** 应用是否已开始关闭 */
  get isStopped(): boolean {
    return this.stopped;
  }

  /**
   * 注册每日归档定时任务
   *
   * 不用 `@Cron` 装饰器：装饰器在模块导入时求值，早于 main.ts 的
   * dotenv.config()，读取 process.env 会漏掉 .env 里的时区配置。
   * 改为模块初始化时从校验后的 env 取值并动态注册。
   */
  onModuleInit(): void {
    if (!this.schedulerRegistry) return;
    const timeZone =
      getLogEnv().LOG_RETENTION_TIMEZONE ?? DEFAULT_LOG_RETENTION_TIMEZONE;
    const job = CronJob.from({
      cronTime: CronExpression.EVERY_DAY_AT_3AM,
      onTick: () => this.onTick(),
      timeZone,
      start: false,
    });
    this.schedulerRegistry.addCronJob(
      LogRetentionScheduler.CRON_JOB_NAME,
      job,
    );
    job.start();
  }

  /**
   * 应用关闭时停止并移除定时任务
   *
   * 热重载/测试中若不移除，调度器会继续持有旧实例的 job，
   * 关闭中的服务仍可能在后台触发归档。
   */
  onModuleDestroy(): void {
    this.stopped = true;
    if (!this.schedulerRegistry) return;
    try {
      const job = this.schedulerRegistry.getCronJob(
        LogRetentionScheduler.CRON_JOB_NAME,
      );
      void job.stop()?.catch((error: unknown) => {
        this.logger.error(
          "停止日志保留定时任务失败",
          error instanceof Error ? error.stack : String(error),
        );
      });
      this.schedulerRegistry.deleteCronJob(LogRetentionScheduler.CRON_JOB_NAME);
    } catch {
      // 任务未注册或已被删除：无需处理
    }
  }
}
