/**
 * @file 用户表单提交数据构建
 *
 * 创建与编辑对空值的语义不同：
 * - 创建：空的可选字段直接省略；
 * - 编辑：空的可选字段提交 null，角色提交空数组，确保可以真正清空。
 */
import type {
  CreateUserParams,
  SysUser,
  UpdateUserParams,
} from "@/services/user";
import { parseStatus } from "@/lib/enum-values";

/** 用户表单值 */
export interface UserFormValues {
  username: string;
  nickname: string;
  password: string;
  email: string;
  phoneNumber: string;
  status: string;
  deptId: string;
  roleIds: string[];
}

function buildBase(values: UserFormValues) {
  return {
    username: values.username.trim(),
    nickname: values.nickname.trim(),
    status: parseStatus(values.status),
  };
}

/** 构建创建用户请求体 */
export function buildCreateUserPayload(
  values: UserFormValues,
): CreateUserParams {
  const payload: CreateUserParams = {
    ...buildBase(values),
    // 密码不允许 trim：首尾空格属于密码本身
    password: values.password,
    roleIds: values.roleIds,
  };

  const email = values.email.trim();
  const phoneNumber = values.phoneNumber.trim();
  if (email) payload.email = email;
  if (phoneNumber) payload.phoneNumber = phoneNumber;
  if (values.deptId) payload.deptId = values.deptId;

  return payload;
}

/** 判断两个角色 ID 集合内容是否一致（忽略顺序） */
function sameRoleIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * 构建编辑用户请求体
 *
 * 仅提交发生变化的 status / roleIds：
 * 后端禁止非超管修改自己的状态和角色，也禁止授予自己未拥有的角色；
 * 未变化时提交这两个字段会让"只改昵称"也触发 403。
 */
export function buildUpdateUserPayload(
  values: UserFormValues,
  original: SysUser | null = null,
): UpdateUserParams {
  const payload: UpdateUserParams = {
    username: values.username.trim(),
    nickname: values.nickname.trim(),
    email: values.email.trim() || null,
    phoneNumber: values.phoneNumber.trim() || null,
  };

  // 后端禁止非超管修改自己的部门；仅在部门实际变化时提交，
  // 避免「只改昵称」也被判定为修改部门而 403。
  const nextDeptId = values.deptId || null;
  const originalDeptId =
    original?.deptId != null ? String(original.deptId) : null;
  if (!original || nextDeptId !== originalDeptId) {
    payload.deptId = nextDeptId;
  }

  const status = parseStatus(values.status);
  if (!original || original.status !== status) {
    payload.status = status;
  }

  if (!original || !sameRoleIds(original.roleIds ?? [], values.roleIds)) {
    payload.roleIds = values.roleIds;
  }

  // 密码不允许 trim：首尾空格属于密码本身。
  // 编辑时密码走独立的重置接口，不进入更新 payload。

  return payload;
}
