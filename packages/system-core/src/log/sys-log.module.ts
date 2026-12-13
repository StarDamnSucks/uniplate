/**
 * @file 日志管理模块
 *
 * 注册日志域服务与 `OperationLogWriter` 实现。PrismaService / RedisService /
 * CacheHelper 由 @Global 模块提供，无需在此重复导入。
 *
 * 标记 @Global：AppModule 的全局 OperationLogInterceptor 需要注入
 * `OPERATION_LOG_WRITER`，而 AppModule 不直接导入 SystemModule。
 */
import { Global, Module } from "@nestjs/common";
import { OPERATION_LOG_WRITER } from "@uniplate/server-core";

import { LogRetentionService } from "./log-retention.service";
import { PrismaOperationLogWriter } from "./operation-log-writer.service";
import { SysLogService } from "./sys-log.service";

@Global()
@Module({
  providers: [
    SysLogService,
    LogRetentionService,
    PrismaOperationLogWriter,
    {
      provide: OPERATION_LOG_WRITER,
      useExisting: PrismaOperationLogWriter,
    },
  ],
  exports: [SysLogService, OPERATION_LOG_WRITER],
})
export class SysLogModule {}
