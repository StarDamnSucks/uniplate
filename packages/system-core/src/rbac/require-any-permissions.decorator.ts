/**
 * @file 任一权限校验装饰器
 *
 * 与 @RequirePermissions() 的 AND 语义互补：只要用户拥有列表中任意一个权限即可访问。
 * 用于表单选项等“多种岗位都可能调用”的接口。
 */

import { SetMetadata } from "@nestjs/common";

/** 任一权限元数据的键名 */
export const ANY_PERMISSIONS_KEY = "anyPermissions";

/**
 * 声明访问接口所需的任一权限
 *
 * @param permissions - 权限标识列表，命中任意一个即放行
 */
export const RequireAnyPermissions = (...permissions: string[]) =>
  SetMetadata(ANY_PERMISSIONS_KEY, permissions);
