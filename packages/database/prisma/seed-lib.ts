/**
 * @file seed 纯函数与数据写入 helper
 *
 * 从 941 行的 seed.ts 拆出，便于 node:test/vitest 直接覆盖。
 */
import { Prisma } from "@prisma/client";
import { isCommonPassword } from "@uniplate/contracts/server";

import {
  OBSOLETE_MENU_PATHS,
  OBSOLETE_PERMISSION_PREFIXES,
} from "./seed-data";

export function assertAdminPasswordStrength(password: string): void {
  const weak =
    password.length < 8 ||
    !/[A-Za-z]/.test(password) ||
    !/\d/.test(password) ||
    isCommonPassword(password);
  if (weak) {
    throw new Error(
      "SEED_ADMIN_PASSWORD 强度不足：至少 8 位、包含字母和数字，且不能是常见弱口令",
    );
  }
}

/**
 * seed 写操作保护：任何环境都必须显式设置 SEED_ALLOW_DESTRUCTIVE=true。
 * 非开发/测试环境还必须提供 SEED_ADMIN_PASSWORD，禁止 admin123 兜底。
 *
 * @returns 用于初始化管理员密码的明文
 */
export function assertSeedAllowed(): string {
  if (process.env["SEED_ALLOW_DESTRUCTIVE"] !== "true") {
    throw new Error(
      "seed 会写入基准数据；如确认要执行，请显式设置 SEED_ALLOW_DESTRUCTIVE=true",
    );
  }

  const adminPassword = process.env["SEED_ADMIN_PASSWORD"]?.trim();
  const isDevOrTest =
    process.env["NODE_ENV"] === "development" || process.env["NODE_ENV"] === "test";

  if (!adminPassword && !isDevOrTest) {
    throw new Error(
      "非开发/测试环境执行 seed 必须设置 SEED_ADMIN_PASSWORD，禁止使用默认密码",
    );
  }

  if (adminPassword) {
    assertAdminPasswordStrength(adminPassword);
  }

  return adminPassword || "admin123";
}

/**
 * 按 path/permission 清理已下线的菜单，避免旧库残留死链接。
 * 仅在 SEED_CLEAN_OBSOLETE_MENUS=true 时执行；先删关联再按子→父顺序删除。
 */
export async function cleanObsoleteMenus(tx: Prisma.TransactionClient): Promise<void> {
  if (process.env["SEED_CLEAN_OBSOLETE_MENUS"] !== "true") return;

  const matches = await tx.sysMenu.findMany({
    where: {
      OR: [
        { path: { in: OBSOLETE_MENU_PATHS } },
        ...OBSOLETE_PERMISSION_PREFIXES.map((prefix) => ({
          permission: { startsWith: prefix },
        })),
      ],
    },
    select: { menuId: true, parentId: true, menuName: true },
  });

  if (matches.length === 0) {
    console.log("[seed] 没有需要清理的下线菜单");
    return;
  }

  const allMenus = await tx.sysMenu.findMany({
    select: { menuId: true, parentId: true, menuName: true },
  });
  const nameById = new Map(
    allMenus.map((menu) => [String(menu.menuId), menu.menuName]),
  );
  const parentById = new Map(
    allMenus.map((menu) => [String(menu.menuId), String(menu.parentId)]),
  );
  const byParent = new Map<
    string,
    Array<{ menuId: bigint; parentId: bigint }>
  >();
  for (const menu of allMenus) {
    const key = String(menu.parentId);
    const list = byParent.get(key) ?? [];
    list.push(menu);
    byParent.set(key, list);
  }

  const ids = new Set<string>();
  const queue: Array<{ menuId: bigint; parentId: bigint }> = [...matches];
  while (queue.length > 0) {
    const current = queue.pop()!;
    const id = String(current.menuId);
    if (ids.has(id)) continue;
    ids.add(id);
    queue.push(...(byParent.get(id) ?? []));
  }

  const depth = new Map<string, number>();
  const getDepth = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    let result = 0;
    let cursor = id;
    const seen = new Set<string>();
    while (
      parentById.has(cursor) &&
      parentById.get(cursor) !== "0" &&
      !seen.has(cursor)
    ) {
      seen.add(cursor);
      cursor = parentById.get(cursor)!;
      result += 1;
    }
    depth.set(id, result);
    return result;
  };

  const ordered = [...ids].sort((a, b) => getDepth(b) - getDepth(a));
  const menuIds = ordered.map((id) => BigInt(id));

  console.log(
    `[seed] 待清理 ${ordered.length} 个下线菜单: ${ordered
      .map((id) => nameById.get(id) ?? id)
      .join(", ")}`,
  );

  if (process.env["SEED_CLEAN_OBSOLETE_MENUS_DRY_RUN"] === "true") {
    console.log("[seed] dry-run：仅打印待删菜单，不执行删除");
    return;
  }

  // 关联清理与菜单删除复用 seed 主事务，避免中途失败留下半清理状态
  await tx.sysRoleMenu.deleteMany({
    where: { menuId: { in: menuIds } },
  });
  for (const id of ordered) {
    await tx.sysMenu.delete({ where: { menuId: BigInt(id) } });
  }
}

/** seed 菜单输入（页面与按钮共用） */
export interface SeedMenuInput {
  /** 基线菜单 ID；新建时尽量沿用，避免破坏既有引用 */
  seedId: number;
  menuName: string;
  menuType: number;
  orderNum: number;
  /** 基线父菜单 ID，会通过 idMap 映射为实际 ID */
  parentId: number;
  path: string | null;
  permission: string | null;
  status: number;
  metaInfo: string;
  /**
   * 是否允许按 seedId 回退匹配。
   * 自动分配的按钮 ID（100 起）可能与旧库自定义菜单撞号，
   * 必须只按 permission 匹配，避免把用户菜单改写成种子按钮。
   */
  matchSeedId: boolean;
}

/**
 * 生成序列同步 SQL
 *
 * 空表时 MAX(col) 为 NULL：两参数 setval 等价于 is_called=true，下一次
 * nextval 会从 2 开始；三参数形式显式传 is_called=false，保证空表首次
 * create 拿到 1。
 *
 * @param table - 表名（调用方传入字面量，不接受外部输入）
 * @param column - 主键列名
 */
export function buildSequenceSyncSql(table: string, column: string): string {
  return `SELECT setval(pg_get_serial_sequence('${table}', '${column}'), COALESCE(MAX(${column}), 1), MAX(${column}) IS NOT NULL) FROM ${table}`;
}

/**
 * 查找基线菜单在目标库中的实际记录
 *
 * 旧库可能因人工调整或历史版本导致 ID 与 seed 基线不一致：
 * 优先按 path（页面）或 permission（按钮）定位，最后才回退到 ID。
 */
export async function findExistingMenuId(
  tx: Prisma.TransactionClient,
  menu: SeedMenuInput,
): Promise<bigint | null> {
  const candidates: Prisma.SysMenuWhereInput[] = [];
  // 所有候选都必须限定未删除：否则会命中管理员已软删的菜单行，update 时
  // 写入 deletedAt: null 把它「复活」成种子菜单，而真正的种子行永远不会被创建。
  // seed 使用裸 PrismaClient（见 seed.ts 顶部说明），没有软删除扩展自动注入条件。
  // 第三个候选按种子 ID 匹配，仅用于显式 ID 的菜单/按钮；自动分配的
  // 按钮 ID 可能撞上旧库自定义菜单，matchSeedId=false 时不做主键回退。
  if (menu.path) candidates.push({ path: menu.path, deletedAt: null });
  if (menu.permission) {
    candidates.push({ permission: menu.permission, deletedAt: null });
  }
  if (menu.matchSeedId) {
    candidates.push({ menuId: BigInt(menu.seedId), deletedAt: null });
  }

  for (const where of candidates) {
    const row = await tx.sysMenu.findFirst({
      where,
      select: { menuId: true },
      orderBy: { menuId: "asc" },
    });
    if (row) return row.menuId;
  }
  return null;
}

/**
 * 按基线全字段 upsert 菜单
 *
 * 找到旧记录时更新全部基线字段（含 name/path/parent/type），避免只同步
 * permission 造成权限码写到错误菜单；找不到时优先使用基线 ID 新建。
 */
export async function upsertSeedMenu(
  tx: Prisma.TransactionClient,
  menu: SeedMenuInput,
  parentId: bigint,
): Promise<bigint> {
  const data = {
    menuName: menu.menuName,
    menuType: menu.menuType,
    orderNum: menu.orderNum,
    parentId,
    path: menu.path,
    permission: menu.permission,
    status: menu.status,
    routerName: menu.path?.replace(/\//g, "_") ?? "",
    metaInfo: menu.metaInfo,
    deletedAt: null,
  } satisfies Prisma.SysMenuUncheckedUpdateInput;

  const existingId = await findExistingMenuId(tx, menu);
  if (existingId !== null) {
    await tx.sysMenu.update({ where: { menuId: existingId }, data });
    return existingId;
  }

  const idInUse = await tx.sysMenu.findUnique({
    where: { menuId: BigInt(menu.seedId) },
    select: { menuId: true },
  });
  const created = await tx.sysMenu.create({
    data: {
      ...(idInUse ? {} : { menuId: BigInt(menu.seedId) }),
      ...data,
      creatorId: BigInt(1),
      createTime: new Date(),
    },
  });
  return created.menuId;
}
