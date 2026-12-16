import { Module } from "@nestjs/common";

import { RbacCacheService } from "./rbac-cache.service";

/**
 * RBAC 缓存模块
 *
 * 导出 `RbacCacheService`，auth/user/role/menu/dept 域按需显式导入本模块。
 * 不用 @Global：依赖关系留在模块图上，单独复用任一领域模块时不会因
 * 缺少 imports 而 DI 失败。PrismaService / RedisService 来自 server-core
 * 的全局基础设施模块，无需在此重复导入。
 */
@Module({
  providers: [RbacCacheService],
  exports: [RbacCacheService],
})
export class RbacModule {}
