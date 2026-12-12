/**
 * @file 菜单管理模块
 *
 * 注册菜单域服务。PrismaService / RedisService / CacheHelper
 * 由 @Global 模块提供，无需在此重复导入。
 */

import { Module } from "@nestjs/common";
import { SysMenuService } from "./sys-menu.service";

@Module({
  providers: [SysMenuService],
  exports: [SysMenuService],
})
export class SysMenuModule {}
