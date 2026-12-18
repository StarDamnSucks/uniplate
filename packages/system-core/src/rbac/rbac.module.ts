import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";

import { RbacCacheService } from "./rbac-cache.service";

/**
 * RBAC 缓存模块
 *
 * 导出 `RbacCacheService`，auth/user/role/menu/dept 域按需显式导入本模块。
 * 不用 @Global：依赖关系留在模块图上，单独复用任一领域模块时不会因
 * 缺少 imports 而 DI 失败。PrismaService / RedisService 通过显式导入
 * ServerCoreModule 获得。
 */
@Module({
  imports: [ServerCoreModule],
  providers: [RbacCacheService],
  exports: [RbacCacheService],
})
export class RbacModule {}
