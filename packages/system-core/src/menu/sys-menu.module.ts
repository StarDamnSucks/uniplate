/**
 * @file 菜单管理模块
 *
 * 注册菜单域服务。PrismaService / RedisService / CacheHelper
 * 由显式导入的 ServerCoreModule 提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { RbacModule } from "../rbac/rbac.module";
import { SysMenuService } from "./sys-menu.service";

@Module({
  imports: [ServerCoreModule, RbacModule],
  providers: [SysMenuService],
  exports: [SysMenuService],
})
export class SysMenuModule {}
