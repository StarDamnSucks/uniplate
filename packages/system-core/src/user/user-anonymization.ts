/**
 * @file 用户注销匿名化
 *
 * 软删除用户时同时清除可识别个人身份的信息（PII），避免「删除」只写
 * `deletedAt`、邮箱/手机号/登录 IP/密码哈希却原样保留。
 *
 * 统一由管理员删除与用户自助注销复用，保证两条入口的匿名化口径一致。
 * 登录日志/操作日志属于安全审计记录，按日志保留期（#69）处理，不在此清理。
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

/** 注销后展示的昵称 */
export const ANONYMIZED_NICKNAME = "已注销用户";

/**
 * 生成注销后的随机用户名
 *
 * `sys_user.username` 是 citext，活跃行有部分唯一索引；随机后缀避免
 * 与现有账号或后续注销账号重名。长度控制在 50 字节以内。
 *
 * @param userId - 被注销用户 ID
 * @returns 形如 `deleted_user_12_ab12cd34ef56` 的用户名
 */
export function buildAnonymizedUsername(userId: bigint): string {
  return `deleted_user_${userId}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

/**
 * 软删除 + PII 匿名化的统一更新字段
 *
 * 保留主键、创建时间等审计骨架，清除邮箱、手机号、头像、登录 IP、
 * 密码哈希、备注与部门归属；递增 authVersion 使已签发的 Access Token
 * 立即失效，清空 refreshTokenHash 使 Refresh Token 无法续期。
 *
 * @param userId - 被注销用户 ID
 * @param now - 删除时间（同一事务内复用，保证批量删除时间一致）
 * @returns Prisma 更新字段
 */
export function buildAnonymizedUserUpdate(
  userId: bigint,
  now: Date = new Date(),
): Prisma.SysUserUncheckedUpdateManyInput {
  return {
    username: buildAnonymizedUsername(userId),
    nickname: ANONYMIZED_NICKNAME,
    email: null,
    phoneNumber: null,
    avatar: "",
    password: "",
    status: 0,
    loginIp: null,
    loginDate: null,
    refreshTokenHash: null,
    mustChangePassword: false,
    authVersion: { increment: 1 },
    remark: null,
    deptId: null,
    deletedAt: now,
  };
}
