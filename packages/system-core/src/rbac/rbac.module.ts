import { Global, Module } from "@nestjs/common";

import { RbacCacheService } from "./rbac-cache.service";

/**
 * RBAC 缓存模块
 *
 * 全局导出 `RbacCacheService`，供 auth/user/role/menu/dept 域注入，
 * 避免每个领域模块重复 imports。PrismaService / RedisService 来自
 * server-core 的 @Global 模块，由 SystemModule 装配的 ServerCoreModule
 * 提供，这里不再重复导入。
 */
@Global()
@Module({
  providers: [RbacCacheService],
  exports: [RbacCacheService],
})
export class RbacModule {}
