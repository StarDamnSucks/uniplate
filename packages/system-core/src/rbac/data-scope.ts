/**
 * @file 数据权限过滤工具
 *
 * 根据用户角色的数据权限范围（dataScope），构建 Prisma 查询条件，
 * 实现行级数据隔离。支持以下权限级别：
 * 1 - 全部数据
 * 2 - 自定义部门数据
 * 3 - 本部门数据
 * 4 - 本部门及以下数据（通过 ancestors 字段匹配）
 * 5 - 仅本人数据
 */

import { CurrentUser } from "@uniplate/server-core";
import { normalizeAncestors } from "../dept/dept-utils";

/** 合并输入：角色的数据范围（dataScope 缺失视为 5） */
export interface RoleScopeInput {
  /** 数据权限范围值（1-5） */
  dataScope?: number;
}

/** 合并后的数据权限范围 */
export interface MergedDataScope {
  /** 生效的数据权限范围值（1-5） */
  dataScope: number;
  /** 已展开的部门集合；仅 dataScope=2 时非空 */
  deptIds: bigint[];
}

/** 数据权限过滤条件，用于 Prisma where 查询 */
export interface DataScopeFilter {
  /** 按部门ID列表过滤 */
  deptId?: { in: bigint[] };
  /** 按用户ID过滤（仅本人数据） */
  userId?: bigint;
}

/** 拒绝全部数据的过滤条件（fail-closed） */
function denyAll(): DataScopeFilter {
  return { deptId: { in: [] } };
}

/**
 * 根据用户角色的数据权限范围构建过滤条件
 *
 * 安全原则：无法确定权限范围时一律拒绝（返回空集合过滤），
 * 避免配置缺失/非法值导致用户看到全部数据。
 *
 * @param user - 当前登录用户信息，包含 id 和 deptId
 * @param dataScope - 数据权限范围值（1-5）
 * @param deptIds - 自定义权限时的部门ID数组
 * @param allDepts - 所有部门列表（用于 level 4 查询子部门）
 * @returns Prisma 查询条件对象，可直接合并到 where 条件中
 *
 * @example
 * // 获取当前用户可见的部门ID过滤条件
 * const filter = buildDataScopeFilter(user, 3);
 * // 返回 { deptId: { in: [user.deptId] } }
 */
export function buildDataScopeFilter(
  user: CurrentUser,
  dataScope: number,
  deptIds?: bigint[],
  allDepts?: Array<{ deptId: bigint; ancestors: string }>,
): DataScopeFilter {
  switch (dataScope) {
    case 1: // 全部数据权限 - 不添加任何过滤条件
      return {};
    case 2: // 自定义数据权限 - 按指定部门ID列表过滤
      return deptIds && deptIds.length > 0
        ? { deptId: { in: deptIds } }
        : denyAll();
    case 3: // 本部门数据权限 - 仅当前用户所在部门
      return user.deptId != null
        ? { deptId: { in: [BigInt(user.deptId)] } }
        : denyAll();
    case 4: // 本部门及以下数据权限 - 通过 ancestors 字段匹配所有子部门
      if (allDepts && user.deptId != null) {
        const userDeptId = BigInt(user.deptId);
        const userDeptIdStr = String(userDeptId);
        // 使用 Set 精确匹配 ancestors 中的部门ID，避免字符串前缀误匹配
        const subDeptIds = allDepts
          .filter((d) => {
            if (d.deptId === userDeptId) return true;
            const ancestors = d.ancestors || "";
            if (!ancestors) return false;
            // 将 ancestors 拆分为 Set 进行精确匹配；兼容历史数据中的前导零
            const ancestorSet = new Set(normalizeAncestors(ancestors).split(","));
            return ancestorSet.has(userDeptIdStr);
          })
          .map((d) => d.deptId);
        return { deptId: { in: subDeptIds } };
      }
      return user.deptId != null
        ? { deptId: { in: [BigInt(user.deptId)] } }
        : denyAll();
    case 5: // 仅本人权限 - 只能查看自己创建的数据
      return { userId: BigInt(user.id) };
    default:
      // 未知权限范围：拒绝访问，避免误开放全部数据
      return denyAll();
  }
}

/**
 * 展开「本部门及以下」的部门 ID 集合
 *
 * @param ownDeptId - 用户所在部门
 * @param allDepts - 全部部门；缺失时退化为仅本部门（与 buildDataScopeFilter 的兜底一致）
 */
function subtreeDeptIds(
  ownDeptId: bigint,
  allDepts?: Array<{ deptId: bigint; ancestors: string }>,
): bigint[] {
  if (!allDepts) return [ownDeptId];
  const ownDeptIdStr = String(ownDeptId);
  return allDepts
    .filter((dept) => {
      if (dept.deptId === ownDeptId) return true;
      if (!dept.ancestors) return false;
      // 逐 ID 精确匹配，避免 "1" 命中 "10" 的前缀误判
      return new Set(normalizeAncestors(dept.ancestors).split(",")).has(
        ownDeptIdStr,
      );
    })
    .map((dept) => dept.deptId);
}

/**
 * 合并多个角色的数据权限范围（并集语义）
 *
 * 背景：1-5 五级范围**不是按子集关系排列**的——4（本部门及以下）⊃ 3（本部门），
 * 而 3 < 4。直接取数值最小值会让「3 + 4」的用户只能看到本部门，把 4 授予的
 * 子部门静默丢掉；「2（部门 X）+ 3」会丢掉本部门。这里改为按并集合并：
 *
 * - 任一角色为 1（全部数据）→ 1；
 * - 只有 5（仅本人）→ 5，继续按 userId 过滤；
 * - 单一 3 或 4 且无自定义部门 → 保持原值（缓存结构与旧版本一致）；
 * - 其余组合 → 把 2 的自定义部门、3 的本部门、4 的本部门子树合并为显式部门
 *   集合，用 scope=2 的语义下发（集合已展开，不再依赖 deptId 字段）。
 *
 * 说明：5 与部门范围的并集在 SQL 上应为「本部门 OR 本人」。这里取更宽松的
 * 部门范围（本部门内本人创建的记录必然也在范围内），与单角色时的既有行为一致；
 * 若合并后的部门集合为空（如 scope=2 未配置任何部门），则回退为 5，
 * 避免空集合被下发给 buildDataScopeFilter 后解析成「拒绝全部」。
 *
 * @param roles - 用户所有启用角色的数据范围
 * @param ownDeptId - 用户所在部门
 * @param customDeptIds - scope=2 角色关联的自定义部门并集
 * @param allDepts - 全部部门（scope=4 展开子树时必需）
 * @returns 合并结果；无角色时返回 null（调用方按 fail-closed 处理）
 */
export function mergeRoleScopes(
  roles: RoleScopeInput[],
  ownDeptId: bigint | null,
  customDeptIds: bigint[] = [],
  allDepts?: Array<{ deptId: bigint; ancestors: string }>,
): MergedDataScope | null {
  if (roles.length === 0) return null;

  const scopes = roles.map((role) => {
    const value = role.dataScope;
    return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5
      ? (value as number)
      : 5;
  });

  // 1. 任一角色拥有全部数据权限
  if (scopes.includes(1)) return { dataScope: 1, deptIds: [] };

  // 2. 只有「仅本人」角色：保持 scope=5（按 userId 过滤）
  const hasDeptScope = scopes.some(
    (scope) => scope === 2 || scope === 3 || scope === 4,
  );
  if (!hasDeptScope) return { dataScope: 5, deptIds: [] };

  // 3. 单一部门范围且没有自定义部门：保持原值，避免不必要的集合展开
  const deptScopes = new Set(scopes.filter((scope) => scope !== 5));
  if (deptScopes.size === 1 && (deptScopes.has(3) || deptScopes.has(4))) {
    return { dataScope: [...deptScopes][0] as number, deptIds: [] };
  }

  // 4. 并集：自定义部门 + 本部门 + 本部门子树
  const merged = new Set<string>();
  for (const deptId of customDeptIds) merged.add(String(deptId));
  for (const scope of deptScopes) {
    if (scope !== 3 && scope !== 4) continue;
    if (ownDeptId === null) continue;
    if (scope === 3) {
      merged.add(String(ownDeptId));
      continue;
    }
    for (const deptId of subtreeDeptIds(ownDeptId, allDepts)) {
      merged.add(String(deptId));
    }
  }

  // 并集为空但存在「仅本人」角色：空部门集合会被 buildDataScopeFilter
  // 解析为 denyAll，比原来的 5 更严格；此时回退到 scope=5。
  if (merged.size === 0 && scopes.includes(5)) {
    return { dataScope: 5, deptIds: [] };
  }

  return {
    dataScope: 2,
    deptIds: [...merged].map((deptId) => BigInt(deptId)),
  };
}
