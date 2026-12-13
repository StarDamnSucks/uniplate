import { Global, Module } from "@nestjs/common";
import { RedisService } from "./redis.service";
import { CacheHelper } from "../../common/helpers/cache-helper";

/**
 * Redis 全局模块
 *
 * 注册为全局模块，使 RedisService 和 CacheHelper 可在任何模块中通过依赖注入使用，
 * 无需在各模块中重复导入。
 *
 */
@Global()
@Module({
  providers: [RedisService, CacheHelper],
  exports: [RedisService, CacheHelper],
})
export class RedisModule {}
