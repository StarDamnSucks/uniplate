/**
 * @file 用户管理控制器模块
 *
 * 只导入用户领域模块 SysUserModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysUserModule } from "@uniplate/system-core";
import { SysUserController } from "./sys-user.controller";

@Module({
  imports: [SysUserModule],
  controllers: [SysUserController],
})
export class SysUserControllerModule {}
