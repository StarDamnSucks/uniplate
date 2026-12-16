/**
 * @file Prisma 全局模块
 *
 * 将 PrismaService 注册为全局可注入服务，
 * 所有功能模块无需单独导入即可使用
 */

import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
