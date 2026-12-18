import { Module } from "@nestjs/common";
import { RedisService } from "./redis.service";
import { CacheHelper } from "../../common/helpers/cache-helper";

/**
 * Redis 模块
 *
 * 注册 RedisService 与 CacheHelper。本模块不使用 @Global()：需要缓存的模块必须
 * 显式导入 ServerCoreModule（由它聚合并导出本模块），让依赖关系留在模块图上。
 */
@Module({
  providers: [RedisService, CacheHelper],
  exports: [RedisService, CacheHelper],
})
export class RedisModule {}
