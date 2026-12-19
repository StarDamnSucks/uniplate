/**
 * @file 树形结构构建工具
 *
 * 提供通用的扁平列表转树形结构方法，使用 Map 实现 O(n) 复杂度。
 * 适用于菜单树、部门树等场景。
 *
 * 支持孤儿节点检测：当节点的 parentId 指向不存在的父节点时，
 * 可通过 `rootValue` 参数区分真正的根节点和孤儿节点。
 */

import { Logger } from "@nestjs/common";

/** buildTree 日志实例 */
const buildTreeLogger = new Logger("buildTree");

/**
 * 将未知的 ID 值转换为字符串键
 *
 * 仅数字/字符串/BigInt 等标量按原值转换；对象使用显式 toString 结果，
 * 避免隐式 String() 落入 Object 的默认实现。
 */
function stringifyKey(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "bigint":
    case "boolean":
    case "symbol":
      return value.toString();
    case "undefined":
      return "";
    case "object":
      return value === null ? "" : Object.prototype.toString.call(value);
    case "function":
      return Object.prototype.toString.call(value);
  }
}

/** buildTree 选项 */
export interface BuildTreeOptions {
  /** 根节点的 parentId 值（默认 0）。parentId 等于此值的节点视为根节点 */
  rootValue?: number | string | bigint;
  /** 是否严格模式：孤儿节点抛出异常而非静默挂到根（默认 false） */
  strict?: boolean;
}

/**
 * 树节点类型
 *
 * children 在运行时是递归的同构节点，因此类型也递归描述，
 * 调用方无需再把 `children: T[]` 断言成更深的树节点类型。
 */
export type TreeNode<T> = T & { children: TreeNode<T>[] };

/**
 * 将扁平列表构建为树形结构
 *
 * @param items - 扁平数据列表
 * @param idKey - ID 字段名（默认 'id'）
 * @param parentKey - 父级 ID 字段名（默认 'parentId'）
 * @param options - 可选配置
 * @returns 嵌套的树形数组，每个节点包含 children 子节点数组
 * @throws 严格模式下，若存在孤儿节点则抛出异常
 */
export function buildTree<T extends Record<string, unknown>>(
  items: T[],
  idKey = "id",
  parentKey = "parentId",
  options?: BuildTreeOptions,
): TreeNode<T>[] {
  const rootValue = options?.rootValue ?? 0;
  const strict = options?.strict ?? false;

  // 使用字符串作 Map key，统一兼容 BigInt/Number/String 类型
  const map = new Map<string, TreeNode<T>>();
  const roots: TreeNode<T>[] = [];

  // 第一遍：建立 Map，初始化 children（key 统一转换为字符串）
  for (const item of items) {
    const key = stringifyKey(item[idKey]);
    map.set(key, { ...item, children: [] });
  }

  // 第二遍：挂载到父节点
  const orphans: unknown[] = [];
  for (const item of map.values()) {
    const parentId = item[parentKey];
    // 统一转换为字符串比较，兼容 BigInt/Number/String 类型
    const parentIdStr = stringifyKey(parentId);
    const rootStr = stringifyKey(rootValue);
    const isRoot = parentIdStr === rootStr || parentId == null;

    if (isRoot) {
      // parentId 为根标记值，作为根节点
      roots.push(item);
    } else {
      const parent = map.get(parentIdStr);
      if (parent) {
        parent.children.push(item);
      } else {
        // parentId 指向不存在的节点 — 孤儿节点
        orphans.push(item[idKey]);
        if (strict) {
          throw new Error(
            `buildTree: 孤儿节点 ${stringifyKey(item[idKey])} 的 parentId=${stringifyKey(parentId)} 不存在`,
          );
        }
        // L2: 非严格模式：降级为根节点（向后兼容），收集聚合后统一输出警告
        roots.push(item);
      }
    }
  }

  // 环状数据（A.parent=B、B.parent=A）既不是根也不是孤儿，会从结果中消失；
  // 这里检测不可达节点并告警，避免静默丢整棵子树。
  const visited = new Set<string>();
  const walk = (nodes: TreeNode<T>[]): void => {
    for (const node of nodes) {
      const key = stringifyKey(node[idKey]);
      if (visited.has(key)) continue;
      visited.add(key);
      walk(node.children);
    }
  };
  walk(roots);
  const unreachable = [...map.keys()].filter((key) => !visited.has(key));
  if (unreachable.length > 0) {
    buildTreeLogger.warn(
      `发现 ${unreachable.length} 个不可达节点（疑似父子成环），已从树中排除。前5个: ${unreachable.slice(0, 5).join(", ")}${unreachable.length > 5 ? "..." : ""}`,
    );
  }

  // L2: 孤儿节点聚合警告（避免逐条刷屏）
  if (orphans.length > 0 && !strict) {
    buildTreeLogger.warn(
      `发现 ${orphans.length} 个孤儿节点（parentId 指向不存在的父节点），已移至根节点。前5个: ${orphans.slice(0, 5).map(stringifyKey).join(", ")}${orphans.length > 5 ? "..." : ""}`,
    );
  }

  return roots;
}
