import { Module } from "@nestjs/common";
import { PrismaModule } from "./infrastructure/prisma/prisma.module";
import { RedisModule } from "./infrastructure/redis/redis.module";

/**
 * 基础设施聚合模块：Prisma + Redis。
 *
 * 需要数据库/缓存的模块（业务领域、控制器模块、AppModule）都在 imports 中
 * 显式导入本模块；PrismaModule / RedisModule 不使用 @Global()。Nest 按模块类
 * 去重，多处导入共享同一组 PrismaService / RedisService / CacheHelper 实例。
 */
@Module({
  imports: [PrismaModule, RedisModule],
  exports: [PrismaModule, RedisModule],
})
export class ServerCoreModule {}
