/**
 * @file 角色管理控制器模块
 *
 * 只导入角色领域模块 SysRoleModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysRoleModule } from "@uniplate/system-core";
import { SysRoleController } from "./sys-role.controller";

@Module({
  imports: [SysRoleModule],
  controllers: [SysRoleController],
})
export class SysRoleControllerModule {}
