/**
 * @file 菜单管理模块
 *
 * 注册菜单域服务。PrismaService / RedisService / CacheHelper
 * 由 server-core 的全局基础设施模块提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { RbacModule } from "../rbac/rbac.module";
import { SysMenuService } from "./sys-menu.service";

@Module({
  imports: [RbacModule],
  providers: [SysMenuService],
  exports: [SysMenuService],
})
export class SysMenuModule {}
