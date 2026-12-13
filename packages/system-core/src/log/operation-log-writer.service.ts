/**
 * @file 操作日志写入器实现
 *
 * server-core 的 OperationLogInterceptor 只依赖 OperationLogWriter 接口；
 * Prisma 写入与部门名缓存属于 system-core 的日志域实现。
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { REDIS_KEYS } from "@uniplate/contracts";
import {
  CACHE_TTL,
  CacheHelper,
  type OperationLogPayload,
  type OperationLogWriter,
  PrismaService,
} from "@uniplate/server-core";

@Injectable()
export class PrismaOperationLogWriter implements OperationLogWriter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
  ) {}

  async write(data: OperationLogPayload): Promise<void> {
    await this.prisma.sysOperationLog.create({
      data: data as Prisma.SysOperationLogCreateInput,
    });
  }

  async getDeptName(deptId: string): Promise<string> {
    try {
      // 带版本号写回：部门改名/结构调整时版本号递增，避免并发读把旧名称写回
      return await this.cache.getOrSetVersioned(
        `${REDIS_KEYS.CACHE_DEPT_NAME}${deptId}`,
        REDIS_KEYS.CACHE_DEPTS_VERSION,
        async () => {
          const dept = await this.prisma.sysDept.findUnique({
            where: { deptId: BigInt(deptId) },
            select: { deptName: true },
          });
          return dept?.deptName || "";
        },
        CACHE_TTL.DEPT_NAME,
      );
    } catch {
      return "";
    }
  }
}
