/**
 * @file 日志管理模块
 *
 * 注册日志域服务、`OperationLogWriter` 与登录日志写入器实现。PrismaService /
 * RedisService / CacheHelper 由 @Global 模块提供，无需在此重复导入。
 *
 * 标记 @Global：AppModule 的全局 OperationLogInterceptor 需要注入
 * `OPERATION_LOG_WRITER`，而 AppModule 不直接导入 SystemModule。
 *
 * ScheduleModule 由本模块（定时任务的宿主）显式装配：LogRetentionService
 * 依赖 SchedulerRegistry 注册每日归档任务，不能指望消费方恰好全局导入。
 */
import { Global, Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { OPERATION_LOG_WRITER } from "@uniplate/server-core";

import { LogRetentionService } from "./log-retention.service";
import { LoginLogWriter } from "./login-log-writer.service";
import { PrismaOperationLogWriter } from "./operation-log-writer.service";
import { SysLogService } from "./sys-log.service";

@Global()
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [
    SysLogService,
    LogRetentionService,
    LoginLogWriter,
    PrismaOperationLogWriter,
    {
      provide: OPERATION_LOG_WRITER,
      useExisting: PrismaOperationLogWriter,
    },
  ],
  exports: [SysLogService, LoginLogWriter, OPERATION_LOG_WRITER],
})
export class SysLogModule {}
