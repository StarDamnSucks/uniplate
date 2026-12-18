/**
 * @file Prisma 模块
 *
 * 注册 PrismaService。本模块不使用 @Global()：需要数据库访问的模块必须显式导入
 * ServerCoreModule（由它聚合并导出本模块），让「谁访问数据库」留在模块图上。
 */

import { Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
