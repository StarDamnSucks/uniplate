/**
 * @file 认证控制器模块
 *
 * 只导入认证领域模块 AuthModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { AuthModule } from "@uniplate/system-core";
import { AuthController } from "./auth.controller";

@Module({
  imports: [AuthModule],
  controllers: [AuthController],
})
export class AuthControllerModule {}
