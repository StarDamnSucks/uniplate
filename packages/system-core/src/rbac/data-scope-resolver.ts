/**
 * @file 数据权限解析器
 *
 * 封装数据权限范围的缓存查询与解析逻辑，从 SysUserService 中提取，
 * 降低超大 Service 文件的行数（363 → ~230 行），同时为未来其他需要
 * 数据权限过滤的业务 Service 提供复用能力。
 *
 * 职责：
 * - 从缓存或数据库查询用户角色的数据权限范围（dataScope + deptIds）
 * - 为 scope 4（本部门及以下）构建部门树并传入 buildDataScopeFilter
 * - 将最终的 Prisma 过滤条件注入到 where 参数中
 *
 * 使用方式：
 * ```typescript
 * await resolveAndApplyDataScope(where, currentUser, cacheHelper, prisma);
 * // → where 对象已被注入 deptId / userId 过滤条件
 * ```
 */

import type { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { CacheHelper } from "@uniplate/server-core";
import {
  buildDataScopeFilter,
  mergeRoleScopes,
  type DataScopeFilter,
} from "./data-scope";
import { NOT_DELETED_DEPT_FILTER } from "./relation-filters";
import { findUserRoleIds } from "./queries/role-membership-query";
import { normalizeAncestors } from "../dept/dept-utils";
import { CurrentUser } from "@uniplate/server-core";
import { REDIS_KEYS, CACHE_TTL } from "@uniplate/server-core";

/**
 * 可注入数据范围过滤条件的 where 对象
 *
 * 不绑定具体 Prisma 模型：用户与操作日志都带 deptId / userId 字段，
 * 用通用记录类型让同一套过滤规则可复用于不同模型。
 */
export type DataScopeWhereInput = Record<string, unknown>;

/**
 * 合并数据权限过滤条件
 *
 * 不能直接用 Object.assign 覆盖调用方已有的目标条件（如按 ID 查询时的
 * `userId`、列表筛选的 `deptId`），否则 scope=5 会把目标 ID 覆盖成当前
 * 用户，导致越权校验失效。仅在键冲突时改用 AND 同时保留两者。
 *
 * 导出给无法直接复用 {@link resolveAndApplyDataScope} 的调用方使用
 * （如登录日志只有 username，需要自行折算过滤条件后再合并）。
 */
export function mergeScopeFilter(
  where: DataScopeWhereInput,
  filter: object,
): void {
  const filterRecord = filter as Record<string, unknown>;
  const hasConflict = Object.keys(filterRecord).some(
    (key) => where[key] !== undefined,
  );
  if (!hasConflict) {
    Object.assign(where, filterRecord);
    return;
  }

  const existing = { ...where };
  for (const key of Object.keys(where)) {
    delete where[key];
  }
  Object.assign(where, { AND: [existing, filterRecord] });
}

/** 数据权限范围信息（缓存命中时 BigInt 已被 JSON 序列化为字符串） */
interface ScopeInfo {
  dataScope: number;
  deptIds: Array<bigint | string>;
}

/**
 * 从缓存或数据库解析用户的数据权限范围
 */
async function resolveScopeInfo(
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<ScopeInfo | null> {
  const scopeKey = `${REDIS_KEYS.CACHE_DATA_SCOPE}${currentUser.id}`;
  // 使用全局数据范围版本号：角色/部门变更时递增，阻止查库期间读到的
  // 旧数据范围在失效后被回写；全局版本也避免 clearAll 重置版本号的竞态。
  const versionKey = REDIS_KEYS.CACHE_DATA_SCOPE_VERSION;
  return cacheHelper.getOrSetVersioned<ScopeInfo | null>(
    scopeKey,
    versionKey,
    async () => resolveScopeFromDb(currentUser, prisma),
    CACHE_TTL.PERMISSIONS,
  );
}

/** 读取扁平部门列表（scope=4 匹配子树用） */
async function loadAllDepts(
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<Array<{ deptId: bigint; ancestors: string }>> {
  const cachedDepts = await cacheHelper.getOrSetVersioned<
    Array<{ deptId: bigint | string; ancestors: string }>
  >(
    REDIS_KEYS.CACHE_DEPTS_FLAT,
    REDIS_KEYS.CACHE_DEPTS_VERSION,
    async () =>
      prisma.sysDept.findMany({
        select: { deptId: true, ancestors: true },
      }),
    CACHE_TTL.DEPTS_TREE,
  );
  return cachedDepts.map((dept) => ({
    deptId: BigInt(dept.deptId),
    ancestors: dept.ancestors,
  }));
}

/**
 * 解析当前用户的数据范围过滤条件
 *
 * 返回空对象表示不限制（管理员或 scope=1）；用户没有启用角色时按
 * fail-closed 返回空集合过滤。供无法直接使用 deptId/userId 的调用方
 * （如登录日志只有 username）自行折算过滤条件。
 *
 * @param currentUser - 当前登录用户
 * @param cacheHelper - 缓存工具
 * @param prisma - Prisma 数据库服务
 * @returns 数据范围过滤条件（deptId / userId）
 */
export async function resolveDataScopeFilter(
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<DataScopeFilter> {
  // 管理员不受数据权限限制
  if (currentUser.isAdmin) return {};

  const scopeInfo = await resolveScopeInfo(currentUser, cacheHelper, prisma);

  if (!scopeInfo?.dataScope) {
    return { deptId: { in: [] } };
  }

  // scope=4 时查询部门树（用于匹配本部门及以下）
  const allDepts =
    scopeInfo.dataScope === 4
      ? await loadAllDepts(cacheHelper, prisma)
      : undefined;

  return buildDataScopeFilter(
    currentUser,
    scopeInfo.dataScope,
    scopeInfo.deptIds.map((id) => BigInt(id)),
    allDepts,
  );
}

/**
 * 根据当前用户角色的数据权限范围，解析并注入 where 过滤条件
 *
 * @param where - Prisma where 条件对象（会被原地修改）
 * @param currentUser - 当前登录用户（使用 id 实时查询角色，deptId 用于部门范围过滤）
 * @param cacheHelper - 缓存工具（用于 Cache-Aside 模式）
 * @param prisma - Prisma 数据库服务
 */
export async function resolveAndApplyDataScope(
  where: DataScopeWhereInput,
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<void> {
  mergeScopeFilter(
    where,
    await resolveDataScopeFilter(currentUser, cacheHelper, prisma),
  );
}

/**
 * 解析当前用户可见的部门 ID 集合
 *
 * @returns null 表示不限制（管理员/全部数据），空数组表示无可见部门
 */
export async function resolveVisibleDeptIds(
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<bigint[] | null> {
  if (currentUser.isAdmin) return null;

  const scopeInfo = await resolveScopeInfo(currentUser, cacheHelper, prisma);
  if (!scopeInfo?.dataScope) return [];

  const ownDeptId =
    currentUser.deptId != null ? BigInt(currentUser.deptId) : null;

  switch (scopeInfo.dataScope) {
    case 1:
      return null;
    case 2:
      return scopeInfo.deptIds.map((id) => BigInt(id));
    case 3:
    case 5:
      return ownDeptId !== null ? [ownDeptId] : [];
    case 4: {
      if (ownDeptId === null) return [];
      const allDepts = await loadAllDepts(cacheHelper, prisma);
      return allDepts
        .filter(
          (dept) =>
            dept.deptId === ownDeptId ||
            new Set(normalizeAncestors(dept.ancestors).split(",")).has(
              String(ownDeptId),
            ),
        )
        .map((dept) => dept.deptId);
    }
    default:
      return [];
  }
}

/**
 * 按已解析的数据范围判断一批部门是否可见
 *
 * @param deptIds - 待判断的部门 ID
 * @param currentUser - 当前登录用户
 * @param scopeInfo - 已解析的数据范围
 * @param allDepts - 扁平部门列表（scope=4 时必需）
 * @returns 与 deptIds 一一对应的可见性数组
 */
function evaluateDeptsInScope(
  deptIds: bigint[],
  currentUser: CurrentUser,
  scopeInfo: ScopeInfo,
  allDepts?: Array<{ deptId: bigint; ancestors: string }>,
): boolean[] {
  const ownDeptId =
    currentUser.deptId != null ? BigInt(currentUser.deptId) : null;

  switch (scopeInfo.dataScope) {
    case 1:
      return deptIds.map(() => true);
    case 2: {
      const allowed = new Set(
        scopeInfo.deptIds.map((id) => String(BigInt(id))),
      );
      return deptIds.map((id) => allowed.has(String(id)));
    }
    case 3:
    case 5:
      return deptIds.map((id) => ownDeptId !== null && ownDeptId === id);
    case 4: {
      if (ownDeptId === null) return deptIds.map(() => false);
      const ownDeptKey = String(ownDeptId);
      // 本部门总是可见（即使部门树缓存里暂时没有它），与单部门版本保持一致
      const visible = new Set([ownDeptKey]);
      for (const dept of allDepts ?? []) {
        if (
          new Set(normalizeAncestors(dept.ancestors).split(",")).has(
            ownDeptKey,
          )
        ) {
          visible.add(String(dept.deptId));
        }
      }
      return deptIds.map((id) => visible.has(String(id)));
    }
    default:
      return deptIds.map(() => false);
  }
}

/**
 * 批量判断目标部门是否在操作者的数据权限范围内
 *
 * 与逐个调用 {@link isDeptInDataScope} 相比只解析一次数据范围（以及一次部门树），
 * 避免 N 个部门触发 N 次缓存/数据库查询。返回顺序与入参一致。
 *
 * @param deptIds - 待判断的部门 ID（允许重复）
 * @param currentUser - 当前登录用户
 * @param cacheHelper - 缓存工具
 * @param prisma - Prisma 数据库服务
 * @returns 与 deptIds 一一对应的可见性数组
 */
export async function areDeptsInDataScope(
  deptIds: bigint[],
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<boolean[]> {
  if (deptIds.length === 0) return [];
  if (currentUser.isAdmin) return deptIds.map(() => true);

  const scopeInfo = await resolveScopeInfo(currentUser, cacheHelper, prisma);
  if (!scopeInfo?.dataScope) return deptIds.map(() => false);

  const allDepts =
    scopeInfo.dataScope === 4
      ? await loadAllDepts(cacheHelper, prisma)
      : undefined;
  return evaluateDeptsInScope(deptIds, currentUser, scopeInfo, allDepts);
}

/**
 * 在事务内批量判断目标部门是否在操作者的数据权限范围内
 *
 * 不走 CacheHelper：部门树写事务拿到 advisory lock 后调用，必须按事务内
 * 最新角色关联与部门 ancestors 判定。全局权限缓存版本在结构变更提交后才
 * 递增，等锁者若读缓存可能仍拿到旧范围，导致写操作跨出数据权限。
 *
 * @param deptIds - 待判断的部门 ID
 * @param currentUser - 当前登录用户
 * @param tx - Prisma 事务客户端
 * @returns 与 deptIds 一一对应的可见性数组
 */
export async function areDeptsInDataScopeInTx(
  deptIds: bigint[],
  currentUser: CurrentUser,
  tx: Prisma.TransactionClient,
): Promise<boolean[]> {
  if (deptIds.length === 0) return [];
  if (currentUser.isAdmin) return deptIds.map(() => true);

  const scopeInfo = await resolveScopeFromDb(currentUser, tx);
  if (!scopeInfo?.dataScope) return deptIds.map(() => false);

  const allDepts =
    scopeInfo.dataScope === 4
      ? await tx.sysDept.findMany({
          select: { deptId: true, ancestors: true },
        })
      : undefined;
  return evaluateDeptsInScope(deptIds, currentUser, scopeInfo, allDepts);
}

/**
 * 判断目标部门是否在操作者的数据权限范围内
 *
 * 用于创建/更新用户时校验 deptId，避免普通用户把用户挂到任意部门。
 * scope=5（仅本人）仅允许操作者自己的部门或无部门。
 *
 * 需要连续判断多个部门时改用 {@link areDeptsInDataScope}，避免循环内重复解析。
 */
export async function isDeptInDataScope(
  deptId: bigint,
  currentUser: CurrentUser,
  cacheHelper: CacheHelper,
  prisma: PrismaService,
): Promise<boolean> {
  const [allowed] = await areDeptsInDataScope(
    [deptId],
    currentUser,
    cacheHelper,
    prisma,
  );
  return allowed ?? false;
}

/**
 * 从数据库解析用户角色的数据权限范围
 *
 * 多角色按**并集**合并，而不是取数值最小的 dataScope：1-5 五级范围并不按
 * 子集关系排列（4 ⊃ 3 但 3 < 4），取最小值会让「3 + 4」的用户丢掉子部门。
 * 合并规则见 {@link mergeRoleScopes}。
 *
 * @param currentUser - 当前用户
 * @param prisma - 数据库服务或事务客户端
 * @returns 数据权限范围信息，用户无启用角色时返回 null
 */
async function resolveScopeFromDb(
  currentUser: CurrentUser,
  prisma: Prisma.TransactionClient,
): Promise<{ dataScope: number; deptIds: bigint[] } | null> {
  // 以数据库为准查询用户角色，避免 JWT 中 roleIds 过期导致数据权限滞后
  const roleIds = await findUserRoleIds(
    prisma,
    BigInt(currentUser.id),
    "active",
  );
  if (roleIds.length === 0) return null;
  const roles = await prisma.sysRole.findMany({
    where: { roleId: { in: roleIds }, status: 1 },
    // 只取合并数据范围需要的两列：角色名、备注等字段与本逻辑无关
    select: { roleId: true, dataScope: true },
  });

  if (roles.length === 0) return null;

  const scopes = roles.map((item) => item.dataScope ?? 5);
  // scope=2 的自定义部门需要额外查询
  const customRoleIds = roles
    .filter((item) => item.dataScope === 2)
    .map((item) => item.roleId);
  // 只有「4 与 2/3 混合」才需要在合并阶段展开子树：
  // 单一 scope=4 保持原值，由 resolveAndApplyDataScope 走带缓存的部门树加载，
  // 避免同一次解析里查两遍部门表。
  const needsDeptTree =
    scopes.includes(4) && scopes.some((scope) => scope === 2 || scope === 3);

  const [roleDepts, allDepts] = await Promise.all([
    customRoleIds.length > 0
      ? prisma.sysRoleDept.findMany({
          // 过滤历史遗留的已删除部门关联：与 getRoleDepts 的回显口径一致，
          // 否则已删部门仍会被当成有效的数据权限。
          where: {
            roleId: { in: customRoleIds },
            dept: NOT_DELETED_DEPT_FILTER,
          },
          select: { deptId: true },
        })
      : Promise.resolve([] as Array<{ deptId: bigint }>),
    needsDeptTree
      ? prisma.sysDept.findMany({ select: { deptId: true, ancestors: true } })
      : Promise.resolve(undefined as
          | Array<{ deptId: bigint; ancestors: string }>
          | undefined),
  ]);

  return mergeRoleScopes(
    roles.map((item) => ({ dataScope: item.dataScope ?? 5 })),
    currentUser.deptId != null ? BigInt(currentUser.deptId) : null,
    [...new Set(roleDepts.map((item) => item.deptId))],
    allDepts,
  );
}
