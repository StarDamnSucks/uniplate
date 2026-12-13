import { Global, Module } from "@nestjs/common";
import { PrismaModule, RedisModule } from "@uniplate/server-core";

import { RbacCacheService } from "./rbac-cache.service";

/**
 * RBAC 缓存模块
 *
 * 全局导出 `RbacCacheService`，供 auth/user/role/menu/dept 域注入，
 * 避免每个领域模块重复 imports。
 */
@Global()
@Module({
  imports: [PrismaModule, RedisModule],
  providers: [RbacCacheService],
  exports: [RbacCacheService],
})
export class RbacModule {}
