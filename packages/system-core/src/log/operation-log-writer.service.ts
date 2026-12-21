/**
 * @file 操作日志写入器实现
 *
 * server-core 的 OperationLogInterceptor 只依赖 OperationLogWriter 接口；
 * Prisma 写入与部门名缓存属于 system-core 的日志域实现。
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { REDIS_KEYS } from "@uniplate/contracts/server";
import {
  CACHE_TTL,
  CacheHelper,
  type OperationLogPayload,
  type OperationLogWriter,
  PrismaService,
} from "@uniplate/server-core";

/** 死信表中错误信息的最大长度，避免异常文本撑爆存储 */
const MAX_DEAD_LETTER_ERROR_LENGTH = 4000;

/**
 * 把日志 payload 转成可存入 JSONB 的值
 *
 * userId / deptId 是 BigInt，JSON 不支持；统一转字符串（与接口响应中
 * BigInt ID 的表现一致），其余字段（含 Date）按 JSON 默认规则序列化。
 *
 * @param data - 操作日志 payload
 */
function serializeOperationLogPayload(
  data: OperationLogPayload,
): Prisma.InputJsonObject {
  return JSON.parse(
    JSON.stringify(data, (_key: string, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  ) as Prisma.InputJsonObject;
}

/**
 * 把操作日志 payload 显式映射为 Prisma 创建输入
 *
 * 不使用类型断言：逐字段映射后，表结构改名、改类型或新增必填列会直接编译失败，
 * 避免 payload 与表结构漂移只在运行时暴露；payload 新增字段也会被下方编译期检查拦截。
 *
 * @param data - 操作日志 payload
 */
function toOperationLogCreateInput(
  data: OperationLogPayload,
): Prisma.SysOperationLogCreateInput {
  const input = {
    deliveryKey: data.deliveryKey,
    businessType: data.businessType,
    requestMethod: data.requestMethod,
    requestModule: data.requestModule,
    requestUrl: data.requestUrl,
    calledMethod: data.calledMethod,
    operatorType: data.operatorType,
    userId: data.userId,
    username: data.username,
    operatorIp: data.operatorIp,
    operatorLocation: data.operatorLocation,
    deptId: data.deptId,
    deptName: data.deptName,
    operationParam: data.operationParam,
    operationResult: data.operationResult,
    status: data.status,
    errorStack: data.errorStack,
    costTime: data.costTime,
    operationTime: data.operationTime,
  } satisfies Prisma.SysOperationLogCreateInput;
  // 编译期校验：payload 的每个字段都必须出现在映射结果中，避免新增字段被静默丢弃
  const mapped: Record<keyof OperationLogPayload, unknown> = input;
  void mapped;
  return input;
}

@Injectable()
export class PrismaOperationLogWriter implements OperationLogWriter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
  ) {}

  async write(data: OperationLogPayload): Promise<void> {
    // delivery_key 上的唯一索引 + ON CONFLICT DO NOTHING：写库成功但客户端
    // 超时/断连后的重试、以及 spool 重放，都不会产生重复审计行。
    await this.prisma.sysOperationLog.createMany({
      data: [toOperationLogCreateInput(data)],
      skipDuplicates: true,
    });
  }

  async writeDeadLetter(
    data: OperationLogPayload,
    error: string,
    attempts: number,
  ): Promise<void> {
    await this.prisma.sysOperationLogDeadLetter.createMany({
      data: [
        {
          deliveryKey: data.deliveryKey,
          payload: serializeOperationLogPayload(data),
          error: error.slice(0, MAX_DEAD_LETTER_ERROR_LENGTH),
          attempts,
        },
      ],
      skipDuplicates: true,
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
