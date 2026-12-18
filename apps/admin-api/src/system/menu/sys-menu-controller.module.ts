/**
 * @file 菜单管理控制器模块
 *
 * 只导入菜单领域模块 SysMenuModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysMenuModule } from "@uniplate/system-core";
import { SysMenuController } from "./sys-menu.controller";

@Module({
  imports: [SysMenuModule],
  controllers: [SysMenuController],
})
export class SysMenuControllerModule {}
