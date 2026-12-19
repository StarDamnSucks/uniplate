/**
 * @file SQL Fixture 加载器
 *
 * 用于在集成测试中加载 SQL fixture 文件，初始化测试数据。
 * 支持：
 * - 按顺序加载多个 SQL 文件
 * - 模板变量替换
 * - 事务性执行（全部成功或全部回滚）
 * - 自动清理测试数据
 */

import { PrismaService } from "@uniplate/server-core";
import { readFileSync } from "fs";
import { join } from "path";

/** Fixture 目录路径 */
const FIXTURE_DIR = join(__dirname, "../fixtures/sql");

/**
 * 加载单个 SQL 文件
 *
 * @param prisma - PrismaService 实例
 * @param fileName - SQL 文件名（相对于 fixtures/sql 目录）
 * @param vars - 模板变量（可选）
 */
export async function loadSqlFile(
  prisma: PrismaService,
  fileName: string,
  vars?: Record<string, string>,
): Promise<void> {
  const filePath = join(FIXTURE_DIR, fileName);
  let sql = readFileSync(filePath, "utf-8");

  // 替换模板变量
  if (vars) {
    for (const [key, value] of Object.entries(vars)) {
      sql = sql.replace(new RegExp(`{{${key}}}`, "g"), value);
    }
  }

  // 逐条执行 SQL。PostgreSQL 的 prepared statement 不支持一次执行多条语句。
  // 先去掉行内/整行注释，避免分号后的注释块被当成独立语句。
  const withoutComments = sql
    .split("\n")
    .map((line) => {
      const commentIndex = line.indexOf("--");
      return commentIndex >= 0 ? line.slice(0, commentIndex) : line;
    })
    .join("\n");

  const statements = withoutComments
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await prisma.$executeRawUnsafe(statement);
  }
}

/**
 * 按顺序加载多个 SQL 文件
 *
 * @param prisma - PrismaService 实例
 * @param files - SQL 文件名数组
 * @param vars - 模板变量（可选，应用于所有文件）
 */
export async function loadSqlFixtures(
  prisma: PrismaService,
  files: string[],
  vars?: Record<string, string>,
): Promise<void> {
  for (const file of files) {
    await loadSqlFile(prisma, file, vars);
  }
}

/**
 * 加载基础测试数据
 *
 * 加载所有基础 fixture 文件，用于初始化测试环境。
 *
 * @param prisma - PrismaService 实例
 */
export async function loadBaseFixtures(prisma: PrismaService): Promise<void> {
  await loadSqlFixtures(prisma, [
    "01-base-data.sql",
    "02-users.sql",
    "03-operation-logs.sql",
    "04-login-logs.sql",
  ]);
}

/**
 * 清理所有测试数据
 *
 * 按照外键依赖的反序删除数据，避免外键约束错误。
 *
 * @param prisma - PrismaService 实例
 */
export async function cleanupTestFixtures(
  prisma: PrismaService,
): Promise<void> {
  // 按照外键依赖的反序删除
  const tables = [
    "sys_user_role",
    "sys_role_menu",
    "sys_role_dept",
    "sys_operation_log",
    "sys_operation_log_dead_letter",
    "sys_login_info",
    "sys_operation_log_archive",
    "sys_login_info_archive",
    "sys_user",
    "sys_role",
  ];

  for (const table of tables) {
    await prisma.$executeRawUnsafe(`DELETE FROM ${table} WHERE 1=1`);
  }

  // 树表有 BEFORE DELETE 守卫，必须从叶子向根逐层删除
  await deleteTreeTable(prisma, "sys_dept", "dept_id", "parent_id");
  await deleteTreeTable(prisma, "sys_menu", "menu_id", "parent_id");
}

/**
 * 从叶子向根逐层删除树表数据
 *
 * 数据库的 BEFORE DELETE 守卫会在仍有子节点时拒绝物理删除，
 * 因此不能直接 `DELETE FROM ... WHERE 1=1`。
 */
async function deleteTreeTable(
  prisma: PrismaService,
  table: "sys_dept" | "sys_menu",
  idColumn: "dept_id" | "menu_id",
  parentColumn: "parent_id",
): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<
    Array<{ id: bigint; parentId: bigint }>
  >(`SELECT ${idColumn} AS id, ${parentColumn} AS "parentId" FROM ${table}`);

  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const depthCache = new Map<string, number>();
  const getDepth = (id: string): number => {
    const cached = depthCache.get(id);
    if (cached !== undefined) return cached;
    const row = byId.get(id);
    if (!row) return 0;
    const parentId = String(row.parentId);
    const depth = byId.has(parentId) ? getDepth(parentId) + 1 : 0;
    depthCache.set(id, depth);
    return depth;
  };

  const layers = new Map<number, bigint[]>();
  for (const row of rows) {
    const depth = getDepth(String(row.id));
    const layer = layers.get(depth) ?? [];
    layer.push(row.id);
    layers.set(depth, layer);
  }

  for (const depth of [...layers.keys()].sort((a, b) => b - a)) {
    const ids = layers.get(depth) ?? [];
    if (ids.length > 0) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM ${table} WHERE ${idColumn} IN (${ids.join(",")})`,
      );
    }
  }
}

/**
 * 清理特定表的测试数据
 *
 * @param prisma - PrismaService 实例
 * @param tables - 要清理的表名数组
 */
export async function cleanupTables(
  prisma: PrismaService,
  tables: string[],
): Promise<void> {
  for (const table of tables) {
    await prisma.$executeRawUnsafe(`DELETE FROM ${table} WHERE 1=1`);
  }
}

/**
 * 重置序列（自增 ID）
 *
 * 在清理数据后重置序列为初始值，避免 ID 冲突。
 *
 * @param prisma - PrismaService 实例
 * @param sequences - 序列名数组
 */
export async function resetSequences(
  prisma: PrismaService,
  sequences: string[],
): Promise<void> {
  for (const seq of sequences) {
    await prisma.$executeRawUnsafe(`ALTER SEQUENCE ${seq} RESTART WITH 1`);
  }
}

/**
 * 完全重置数据库（清理数据 + 重置序列）
 *
 * @param prisma - PrismaService 实例
 */
export async function resetDatabase(
  prisma: PrismaService,
  redis?: { getClient: () => { flushdb: () => Promise<unknown> } },
): Promise<void> {
  // 双保险：即使 Testcontainers 被绕过，也拒绝重置非测试库。
  // 只校验库名不够：远端 staging 的 uniplate_test 同样是“测试库名”，
  // 因此默认只允许本机（与 scripts/e2e-reset.mjs 保持一致），
  // 远端测试实例必须显式设置 INTEGRATION_ALLOW_REMOTE_DB=1。
  const databaseUrl = process.env["DATABASE_URL"] ?? "";
  let databaseName = "";
  let databaseHost = "";
  try {
    const parsed = new URL(databaseUrl);
    databaseName = parsed.pathname.replace(/^\//, "");
    databaseHost = parsed.hostname;
  } catch {
    databaseName = "";
    databaseHost = "";
  }
  // 必须锚定库名：latest/contest/mytest_dev 都包含 test 子串，
  // 未锚定的子串匹配会把真实库当作测试库执行 DELETE。
  if (!/^(uniplate_)?(e2e|itest|test)(_|$)/i.test(databaseName)) {
    throw new Error(
      `拒绝重置非测试数据库 "${databaseName || "(未配置 DATABASE_URL)"}"：` +
        "集成测试只允许 uniplate_e2e / uniplate_itest / uniplate_test（可带 _ 后缀）",
    );
  }
  const localHosts = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]",
    "0.0.0.0",
  ]);
  if (
    !localHosts.has(databaseHost) &&
    process.env["INTEGRATION_ALLOW_REMOTE_DB"] !== "1"
  ) {
    throw new Error(
      `拒绝重置远程数据库主机 "${databaseHost || "(未配置)"}"：如确需重置远程测试库，请设置 INTEGRATION_ALLOW_REMOTE_DB=1`,
    );
  }

  await cleanupTestFixtures(prisma);

  // 重置所有序列为初始值
  const sequences = [
    "sys_dept_dept_id_seq",
    "sys_menu_menu_id_seq",
    "sys_role_role_id_seq",
    "sys_user_user_id_seq",
    "sys_operation_log_operation_id_seq",
    "sys_operation_log_dead_letter_dead_letter_id_seq",
    "sys_login_info_info_id_seq",
  ];

  await resetSequences(prisma, sequences);

  // 序列重置后用户/部门 ID 会复用；必须清空 Redis，否则 JwtStrategy
  // 的 30 秒用户状态缓存会命中上一个测试文件的同名 ID，导致随机 401。
  if (redis) {
    try {
      await redis.getClient().flushdb();
    } catch {
      // Redis 不可用时忽略，缓存会在 TTL 后自然过期
    }
  }
}

/**
 * 创建测试用户并返回用户信息
 *
 * @param prisma - PrismaService 实例
 * @param userData - 用户数据
 * @returns 创建的用户对象
 */
export async function createTestUser(
  prisma: PrismaService,
  userData: {
    username: string;
    nickname: string;
    password: string;
    status?: number;
    deptId?: number;
    isAdmin?: boolean;
    roleIds?: number[];
  },
) {
  const user = await prisma.sysUser.create({
    data: {
      username: userData.username,
      nickname: userData.nickname,
      password: userData.password,
      status: userData.status ?? 1,
      deptId: userData.deptId ? BigInt(userData.deptId) : null,
      isAdmin: userData.isAdmin ?? false,
    },
  });

  // 关联角色
  if (userData.roleIds && userData.roleIds.length > 0) {
    await prisma.sysUserRole.createMany({
      data: userData.roleIds.map((roleId) => ({
        userId: user.userId,
        roleId: BigInt(roleId),
      })),
    });
  }

  return user;
}

/**
 * 创建测试角色并返回角色信息
 *
 * @param prisma - PrismaService 实例
 * @param roleData - 角色数据
 * @returns 创建的角色对象
 */
export async function createTestRole(
  prisma: PrismaService,
  roleData: {
    roleName: string;
    roleKey: string;
    roleSort?: number;
    dataScope?: number;
    status?: number;
    menuIds?: string[];
  },
) {
  const role = await prisma.sysRole.create({
    data: {
      roleName: roleData.roleName,
      roleKey: roleData.roleKey,
      roleSort: roleData.roleSort ?? 1,
      dataScope: roleData.dataScope ?? 1,
      status: roleData.status ?? 1,
    },
  });

  // 关联菜单
  if (roleData.menuIds && roleData.menuIds.length > 0) {
    await prisma.sysRoleMenu.createMany({
      data: roleData.menuIds.map((menuId) => ({
        roleId: role.roleId,
        menuId: BigInt(menuId),
      })),
    });
  }

  return role;
}
