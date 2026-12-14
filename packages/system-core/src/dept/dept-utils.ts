/**
 * @file 部门管理工具函数
 *
 * 提供部门树形操作相关的通用功能，消除 Service 中的重复代码。
 * 通过纯函数+依赖参数模式，不改变现有 DI 结构。
 */

import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";

/**
 * 规范化 ancestors 字符串
 *
 * 历史数据或直接调用 API 可能产生 "007" 这类前导零，导致 scope=4 的
 * ancestors Set 精确匹配失效。统一转换为 BigInt 再转回字符串。
 */
export function normalizeAncestors(
  ancestors: string | null | undefined,
): string {
  if (!ancestors) return "0";
  const normalized = ancestors
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return String(BigInt(part));
      } catch {
        return "";
      }
    })
    .filter((part) => part !== "");
  return normalized.length > 0 ? normalized.join(",") : "0";
}

/**
 * 获取部门树事务级 advisory lock
 *
 * 必须在事务第一条语句调用，保证父读取、ancestors 计算、写入、
 * 子孙更新使用同一份树快照。
 *
 * @param tx - Prisma 事务客户端
 */
export async function lockDeptTree(
  tx: Prisma.TransactionClient,
): Promise<void> {
  // 应用层锁也必须设置 lock_timeout：DB 触发器里的 5s 只覆盖触发器自身的
  // 取锁语句，而 create/update 在第一条 dept 语句之前就在这里等待；
  // 不设置会一直阻塞到连接池/客户端超时。
  await tx.$queryRaw`
    SELECT set_config('lock_timeout', '5s', true) AS applied
  `;
  await tx.$queryRaw`
    SELECT 1 AS locked
    FROM (SELECT pg_advisory_xact_lock(hashtext('sys_dept_tree')::bigint)) AS lock
  `;
}

/**
 * 批量更新子部门的 ancestors 字段
 *
 * 使用原生 SQL 递归 CTE 一次性查出所有子孙部门，
 * 避免 BFS 逐层查询的 N+1 问题。必须在调用方的事务中执行。
 *
 * @param tx - Prisma 事务客户端
 * @param parentId - 父部门 ID
 * @param parentAncestors - 父部门的 ancestors 值
 */
export async function updateChildAncestors(
  tx: Prisma.TransactionClient,
  parentId: bigint,
  parentAncestors: string,
): Promise<void> {
  // 一条递归 CTE 批量重写整棵子树的 ancestors，避免逐行 UPDATE 的
  // N 次往返在事务/advisory lock 内放大（大树移动会触发 P2028 超时）。
  // 原生 SQL 不经过审计扩展，这里显式更新 update_time。
  await tx.$executeRaw`
    WITH RECURSIVE dept_tree AS (
      SELECT
        d.dept_id,
        (${parentAncestors} || ',' || ${String(parentId)}) AS ancestors
      FROM sys_dept d
      WHERE d.parent_id = ${parentId} AND d.deleted_at IS NULL
      UNION ALL
      SELECT
        d.dept_id,
        (dt.ancestors || ',' || dt.dept_id::text) AS ancestors
      FROM sys_dept d
      INNER JOIN dept_tree dt ON d.parent_id = dt.dept_id
      WHERE d.deleted_at IS NULL
    ) CYCLE dept_id SET is_cycle USING path
    UPDATE sys_dept d
    SET ancestors = dt.ancestors,
        update_time = now()
    FROM dept_tree dt
    WHERE d.dept_id = dt.dept_id
      AND NOT dt.is_cycle
  `;
}

/**
 * 计算部门的新 ancestors 值
 *
 * @param prisma - Prisma 事务客户端或 PrismaService 实例
 * @param deptId - 当前部门 ID（用于循环引用检测）
 * @param newParentId - 新父部门 ID（BigInt）
 * @param parentIdStr - 新父部门 ID 字符串（如 "0" 表示顶级）
 * @returns 新的 ancestors 字符串
 * @throws BadRequestException 父部门不存在或产生循环引用
 */
export async function calculateNewAncestors(
  prisma: Prisma.TransactionClient | PrismaService,
  deptId: bigint,
  newParentId: bigint,
  parentIdStr: string,
): Promise<string> {
  // 防止将部门设为自身的子部门
  if (newParentId === deptId) {
    throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "不能将部门设为自身的子部门" });
  }

  // 顶级部门直接返回 "0"
  if (parentIdStr === "0") {
    return "0";
  }

  // 查询父部门
  const parentDept = await prisma.sysDept.findUnique({
    where: { deptId: newParentId },
    select: { ancestors: true, status: true },
  });
  if (!parentDept) {
    throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "父部门不存在" });
  }
  if (parentDept.status !== 1) {
    throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "父部门已停用" });
  }

  // 防止将部门移到自己的子孙节点下（会导致循环引用）
  const parentAncestors = parentDept.ancestors || "";
  if (parentAncestors.split(",").includes(String(deptId))) {
    throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "不能将部门移到自己的子部门下" });
  }

  return `${normalizeAncestors(parentDept.ancestors)},${String(newParentId)}`;
}
