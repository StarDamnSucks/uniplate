/**
 * @file 日志管理模块
 *
 * 注册日志域服务、`OperationLogWriter` 与登录日志写入器实现。PrismaService /
 * RedisService / CacheHelper 由显式导入的 ServerCoreModule 提供。
 *
 * 不用 @Global：AppModule 的全局 OperationLogInterceptor 需要注入
 * `OPERATION_LOG_WRITER`，由 AppModule 显式导入本模块获得。
 *
 * ScheduleModule 由本模块（定时任务的宿主）显式装配：LogRetentionService
 * 依赖 SchedulerRegistry 注册每日归档任务，不能指望消费方恰好全局导入。
 */
import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { OPERATION_LOG_WRITER, ServerCoreModule } from "@uniplate/server-core";

import { LogRetentionService } from "./log-retention.service";
import { LogCleanupTaskService } from "./log-cleanup-task.service";
import { LoginLogWriter } from "./login-log-writer.service";
import { PrismaOperationLogWriter } from "./operation-log-writer.service";
import { SysLogService } from "./sys-log.service";
import { SensitiveAccessAuditService } from "./sensitive-access-audit.service";

@Module({
  imports: [ServerCoreModule, ScheduleModule.forRoot()],
  providers: [
    SysLogService,
    LogRetentionService,
    LogCleanupTaskService,
    LoginLogWriter,
    SensitiveAccessAuditService,
    PrismaOperationLogWriter,
    {
      provide: OPERATION_LOG_WRITER,
      useExisting: PrismaOperationLogWriter,
    },
  ],
  exports: [
    SysLogService,
    LoginLogWriter,
    SensitiveAccessAuditService,
    OPERATION_LOG_WRITER,
  ],
})
export class SysLogModule {}
