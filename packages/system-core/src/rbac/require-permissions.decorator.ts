/**
 * @file 权限校验装饰器
 *
 * 提供 @RequirePermissions() 装饰器，用于声明接口所需的权限标识。
 * 配合 PermissionsGuard 使用，实现基于 RBAC 的接口级权限控制。
 *
 * 权限标识格式通常为：模块:实体:操作（如 'system:user:list'）
 */

import { SetMetadata } from '@nestjs/common';

/** 权限元数据的键名 */
export const PERMISSIONS_KEY = 'permissions';

/**
 * 权限校验装饰器
 *
 * 声明访问该接口所需的权限标识列表。支持传入多个权限标识。
 *
 * @param permissions - 所需的权限标识列表
 * @returns NestJS 元数据装饰器
 *
 * @example
 * // 要求用户拥有 'system:user:list' 权限
 * @RequirePermissions('system:user:list')
 *
 * @example
 * // 要求用户同时拥有所有指定权限（AND 逻辑）
 * @RequirePermissions('system:user:add', 'system:user:edit')
 */
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
