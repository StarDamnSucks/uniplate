import { Module } from "@nestjs/common";
import { PrismaModule } from "./infrastructure/prisma/prisma.module";
import { RedisModule } from "./infrastructure/redis/redis.module";
import { PasswordHasherService } from "./common/security/password-hasher.service";

/**
 * 基础设施聚合模块：Prisma + Redis + 密码哈希。
 *
 * 需要数据库/缓存/密码哈希的模块（业务领域、控制器模块、AppModule）都在
 * imports 中显式导入本模块；PrismaModule / RedisModule 不使用 @Global()。
 * Nest 按模块类去重，多处导入共享同一组实例。
 */
@Module({
  imports: [PrismaModule, RedisModule],
  providers: [PasswordHasherService],
  exports: [PrismaModule, RedisModule, PasswordHasherService],
})
export class ServerCoreModule {}
