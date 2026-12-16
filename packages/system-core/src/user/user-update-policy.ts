/**
 * @file 用户更新策略
 *
 * 从 SysUserService.update / assertUpdateAllowed 中抽出的纯判定：
 * 部门变更推导、敏感字段识别、自我修改限制、Prisma UpdateInput 构建
 * 与缓存失效字段。纯函数不依赖 Prisma 客户端实例，可直接单测。
 */

import type { Prisma } from "@prisma/client";
import { pickDefined } from "@uniplate/server-core";
import type { CurrentUser } from "@uniplate/server-core";
import type { UserCacheField } from "../rbac/rbac-cache.service";
import type { UpdateUserDto } from "./dto/update-user.dto";

/** 部门变更推导结果（ID 统一为字符串，与请求/响应口径一致） */
export interface DeptChange {
  /** 当前部门 ID */
  currentDeptId: string | null;
  /** 本次请求后的部门 ID */
  nextDeptId: string | null;
  /** 是否真的发生变更（未传 deptId 时为 false） */
  deptChanged: boolean;
}

/**
 * 推导部门变更
 *
 * 未传 deptId 表示不改部门；显式 null 表示置空；其余按字符串比较，
 * 避免 bigint 与字符串混用导致误判。
 *
 * @param existingDeptId - 数据库中的当前部门
 * @param requestedDeptId - DTO 中的部门（undefined 表示未传）
 * @returns 当前/目标部门与是否变更
 */
export function resolveDeptChange(
  existingDeptId: bigint | null,
  requestedDeptId: string | null | undefined,
): DeptChange {
  const currentDeptId = existingDeptId != null ? String(existingDeptId) : null;
  const nextDeptId =
    requestedDeptId !== undefined ? requestedDeptId : currentDeptId;
  return {
    currentDeptId,
    nextDeptId,
    deptChanged:
      requestedDeptId !== undefined && nextDeptId !== currentDeptId,
  };
}

/**
 * 是否需要做目标用户角色层级校验
 *
 * 状态变更、角色调整、用户名变更都属于敏感操作，不能作用于
 * 角色权限更高的用户（否则可改掉对方登录账号致其无法登录）。
 *
 * @param data - 更新 DTO
 * @param existingUsername - 目标用户当前用户名
 * @returns 需要校验时为 true
 */
export function needsTargetRoleCheck(
  data: UpdateUserDto,
  existingUsername: string,
): boolean {
  return (
    data.status !== undefined ||
    data.roleIds !== undefined ||
    (data.username !== undefined && data.username !== existingUsername)
  );
}

/**
 * 非超管修改自己时的字段限制
 *
 * @param id - 目标用户 ID
 * @param currentUser - 当前登录用户
 * @param data - 更新 DTO
 * @returns 拒绝文案；允许修改时为 null
 */
export function getSelfUpdateForbiddenMessage(
  id: bigint,
  currentUser: CurrentUser,
  data: UpdateUserDto,
): string | null {
  if (currentUser.isAdmin || id !== BigInt(currentUser.id)) return null;
  if (data.status !== undefined || data.roleIds !== undefined) {
    return "不能修改自己的状态或角色";
  }
  if (data.deptId !== undefined) {
    return "不能修改自己的部门";
  }
  return null;
}

/** 更新计划：部门变更信息 + 交给 Prisma 的字段 */
export interface UserUpdatePlan extends DeptChange {
  updateData: Prisma.SysUserUpdateInput;
}

/**
 * 构建用户更新的完整计划
 *
 * 显式提取允许更新的字段，防止批量赋值攻击；停用用户时撤销
 * Refresh Token 并使旧 Token 失效；部门变更后旧 Access Token 中的
 * deptId 会继续生效，同样递增 authVersion 强制重新登录。
 *
 * @param data - 更新 DTO
 * @param existingDeptId - 数据库中的当前部门
 * @returns 部门变更信息与 Prisma UpdateInput
 */
export function buildUserUpdatePlan(
  data: UpdateUserDto,
  existingDeptId: bigint | null,
): UserUpdatePlan {
  const dept = resolveDeptChange(existingDeptId, data.deptId);

  const updateData = pickDefined(data, [
    "username",
    "nickname",
    "email",
    "phoneNumber",
    "status",
  ]) as Prisma.SysUserUpdateInput;

  if (data.deptId !== undefined) {
    updateData.dept = data.deptId
      ? { connect: { deptId: BigInt(data.deptId) } }
      : { disconnect: true };
  }
  // 与批量停用保持一致：停用用户时撤销 Refresh Token 并使旧 Token 失效
  if (data.status === 0) {
    updateData.refreshTokenHash = null;
    updateData.authVersion = { increment: 1 };
  }
  // 部门变更与停用叠加时 authVersion 只递增一次（与原实现一致）
  if (dept.deptChanged) {
    updateData.authVersion = { increment: 1 };
  }

  return { ...dept, updateData };
}

/** 缓存失效字段的输入 */
export interface UserCacheFieldInput {
  /** 角色关联是否被替换 */
  rolesChanged: boolean;
  /** 请求是否显式携带 deptId */
  deptTouched: boolean;
  /** 请求是否显式携带 status */
  statusTouched: boolean;
  /** 部门是否真的发生变化 */
  deptChanged: boolean;
}

/**
 * 计算更新成功后需要失效的缓存字段
 *
 * permissions 影响权限集合，status 影响 JwtStrategy 的短缓存；
 * 顺序固定为 permissions → status，便于断言与日志阅读。
 *
 * @param input - 变更标记
 * @returns 需要失效的字段（可能为空）
 */
export function resolveUserCacheFields(
  input: UserCacheFieldInput,
): UserCacheField[] {
  const fields: UserCacheField[] = [];
  if (input.rolesChanged || input.deptTouched) fields.push("permissions");
  if (input.statusTouched || input.deptChanged) fields.push("status");
  return fields;
}
