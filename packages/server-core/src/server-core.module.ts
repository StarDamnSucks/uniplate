import { Module } from "@nestjs/common";
import { PrismaModule } from "./infrastructure/prisma/prisma.module";
import { RedisModule } from "./infrastructure/redis/redis.module";

/**
 * 基础设施聚合模块：Prisma + Redis。
 *
 * 这是两个全局模块唯一的装配点：业务模块依赖 @Global 注入即可，
 * 不要再单独 import PrismaModule / RedisModule（重复导入只会制造
 * 两份看起来独立、实际共享实例的依赖声明）。
 */
@Module({
  imports: [PrismaModule, RedisModule],
  exports: [PrismaModule, RedisModule],
})
export class ServerCoreModule {}
