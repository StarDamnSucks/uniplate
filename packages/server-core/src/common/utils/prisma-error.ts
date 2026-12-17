import { ERROR_CODES } from "@uniplate/contracts";
/**
 * @file Prisma 数据库错误处理工具
 *
 * 提供统一的 Prisma 错误处理函数，消除各服务中重复的错误处理逻辑。
 * 主要处理：
 * - P2000：字段值超长 → BadRequestException
 * - P2011：非空约束失败 → BadRequestException
 * - P2023：无效 ID/数据不一致 → BadRequestException
 * - P2004：数据库约束失败 → BadRequestException（旧版/前向兼容）
 * - SQLSTATE 23514：CHECK 约束或触发器真实报错 → BadRequestException
 * - SQLSTATE 55P03：lock_timeout 等锁超时 → ConflictException
 *   （Prisma 6 + PostgreSQL 16 常抛 PrismaClientUnknownRequestError，无 code 字段）
 * - P2002：唯一约束冲突 → ConflictException
 * - P2003：外键约束失败 → BadRequestException
 * - P2014：关系约束失败（关联数据仍被引用） → ConflictException
 * - P2022：数据库列不存在（结构漂移） → InternalServerErrorException
 * - P2034：事务写冲突/死锁 → ConflictException
 * - P2028：事务超时/已关闭等 API 错误 → ConflictException
 * - P2025：记录不存在 → NotFoundException
 */

import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";

/** Prisma 错误码常量 */
const PRISMA_ERROR_CODES = {
  /** 字段值超出数据库列长度 */
  VALUE_TOO_LONG: "P2000",
  /** 非空约束失败 */
  NULL_CONSTRAINT: "P2011",
  /** 数据库约束失败 */
  CONSTRAINT_FAILED: "P2004",
  /** 唯一约束冲突 */
  UNIQUE_CONSTRAINT: "P2002",
  /** 外键约束失败 */
  FOREIGN_KEY_CONSTRAINT: "P2003",
  /** 关系约束失败（关联数据仍被引用） */
  REQUIRED_RELATION: "P2014",
  /** 数据库列不存在（代码与库结构不一致） */
  COLUMN_NOT_FOUND: "P2022",
  /** 列数据类型不一致/无效 ID */
  INCONSISTENT_COLUMN_DATA: "P2023",
  /** 事务写冲突或死锁 */
  WRITE_CONFLICT: "P2034",
  /** 事务 API 错误（超时、事务已关闭等） */
  TRANSACTION_API_ERROR: "P2028",
  /** 更新/删除的记录不存在 */
  RECORD_NOT_FOUND: "P2025",
} as const;

/**
 * 检查异常是否包含指定的 Prisma 错误码
 *
 * @param e - 捕获的异常
 * @param code - Prisma 错误码（如 "P2002"）
 * @returns 是否匹配
 */
function isPrismaError(e: unknown, code: string): boolean {
  return (
    e instanceof Error && "code" in e && (e as { code: string }).code === code
  );
}

/**
 * 判断异常是否为 PostgreSQL CHECK 约束/触发器错误（SQLSTATE 23514）
 *
 * Prisma 6 + PostgreSQL 16 对 CHECK 约束和触发器抛出的
 * `raise_exception` 会包装为 `PrismaClientUnknownRequestError`，
 * 其 `code` 为 undefined，错误消息内包含 `code: "23514"` 或
 * `violates check constraint`。
 *
 * 必须先确认异常类型为 `PrismaClientUnknownRequestError`，避免
 * `PrismaClientValidationError` 因消息里包含用户输入的 "23514"
 * 被误判为数据库约束错误。
 *
 * @param e - 捕获的异常
 * @returns 是否为约束校验错误
 */
function isLockTimeoutError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name !== "PrismaClientUnknownRequestError") return false;
  return (
    e.message.includes("55P03") ||
    e.message.includes("lock timeout") ||
    e.message.includes("canceling statement due to lock timeout")
  );
}

function isCheckConstraintError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name !== "PrismaClientUnknownRequestError") return false;
  return (
    e.message.includes("23514") ||
    e.message.includes("violates check constraint")
  );
}

/**
 * 提取 P2002 的冲突目标（字段名或约束名）
 *
 * Prisma 在不同驱动/约束类型下给出的 `meta.target` 形态不一致：
 * - PostgreSQL 已知字段索引：`["username"]`
 * - 具名约束：`"sys_user_role_pkey"`（字符串）
 * - 部分版本：`undefined`
 *
 * 统一归一化为字符串数组，供调用方按目标细分文案。
 *
 * @param e - 捕获的异常
 * @returns 冲突目标列表；无法解析时返回空数组
 */
export function getUniqueConflictTargets(e: unknown): string[] {
  if (!(e instanceof Error)) return [];
  const meta = (e as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object") return [];
  const target = (meta as { target?: unknown }).target;
  if (Array.isArray(target)) return target.map((item) => String(item));
  if (typeof target === "string") return [target];
  return [];
}

/**
 * 综合处理常见 Prisma 错误
 *
 * 按优先级依次检查：P2000 → P2011 → P2023 → P2004 / SQLSTATE 23514 → 锁超时 →
 * P2002 → P2003 → P2014 → P2022 → P2034 → P2028 → P2025 → 其他（原样抛出）
 *
 * @param e - 捕获的异常
 * @param options - 自定义错误消息配置
 * @param options.uniqueMessage - P2002 的默认文案
 * @param options.uniqueMessageFor - P2002 按冲突目标细分文案；返回 `undefined` 时回退 `uniqueMessage`
 * @param options.notFoundMessage - P2025 的文案
 * @param options.foreignKeyMessage - P2003 的文案
 * @throws BadRequestException 字段超长、非空约束、数据格式不一致、CHECK 约束/触发器拒绝、外键失败时抛出
 * @throws ConflictException 唯一约束冲突、关系约束冲突、写冲突/死锁或事务 API 错误时抛出
 * @throws InternalServerErrorException 数据库列不存在（结构漂移）时抛出
 * @throws NotFoundException 记录不存在时抛出
 */
export function handlePrismaError(
  e: unknown,
  options?: {
    uniqueMessage?: string;
    uniqueMessageFor?: (targets: string[]) => string | undefined;
    notFoundMessage?: string;
    foreignKeyMessage?: string;
  },
): never {
  const { uniqueMessage, uniqueMessageFor, notFoundMessage, foreignKeyMessage } =
    options ?? {};

  if (isPrismaError(e, PRISMA_ERROR_CODES.VALUE_TOO_LONG)) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: "字段长度超出限制" });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.NULL_CONSTRAINT)) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: "必填字段不能为空" });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.INCONSISTENT_COLUMN_DATA)) {
    // 典型场景：int8 越界/非法 ID、列中存了无法转换的数据，属于客户端可纠正的输入问题
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: "参数格式无效" });
  }
  if (
    isPrismaError(e, PRISMA_ERROR_CODES.CONSTRAINT_FAILED) ||
    isCheckConstraintError(e)
  ) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: "数据完整性约束校验失败" });
  }
  if (isLockTimeoutError(e)) {
    throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: "并发冲突，请重试" });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT)) {
    // L25: 事务内可能同时写入主表与关联表，按冲突目标给出准确文案
    const detail = uniqueMessageFor?.(getUniqueConflictTargets(e));
    throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: detail ?? uniqueMessage ?? "数据已存在",
      });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.FOREIGN_KEY_CONSTRAINT)) {
    throw new BadRequestException({
        code: ERROR_CODES.BAD_REQUEST,
        message: foreignKeyMessage ?? "关联数据不存在",
      });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.REQUIRED_RELATION)) {
    throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: "关联数据仍被引用，无法完成操作",
      });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.COLUMN_NOT_FOUND)) {
    // 列不存在是数据库结构漂移（迁移未执行/版本不一致），属于服务端故障，
    // 不能伪装成 400；生产环境由全局过滤器统一脱敏。
    throw new InternalServerErrorException({
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "服务器内部错误",
      });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.WRITE_CONFLICT)) {
    throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: "并发冲突，请重试" });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.TRANSACTION_API_ERROR)) {
    throw new ConflictException({ code: ERROR_CODES.CONFLICT, message: "并发冲突，请重试" });
  }
  if (isPrismaError(e, PRISMA_ERROR_CODES.RECORD_NOT_FOUND)) {
    throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: notFoundMessage ?? "记录不存在",
      });
  }
  throw e;
}
