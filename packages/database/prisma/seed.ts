/**
 * @file 种子数据脚本
 *
 * ⚠️ 本脚本刻意使用**未加扩展**的裸 `PrismaClient`（不是 `PrismaService`）：
 * 软删除扩展会拦截 `delete` / `deleteMany` 并禁止在软删模型上 `upsert`，
 * 而 seed 需要复活软删的种子记录、物理清理已下线菜单。**不要**把它改成
 * `PrismaService` 或套上 `softDeleteExtension`，否则 seed 会大量失败。
 *
 * 执行顺序：部门/角色/用户事务 → 菜单事务 → 序列同步 → 缓存失效。
 * 全程使用显式主键 upsert，任一步失败后重跑即可收敛。
 */
import { PrismaClient } from "@prisma/client";
import { BCRYPT_SALT_ROUNDS } from "@uniplate/contracts/server";
import bcrypt from "bcryptjs";

import { invalidateSeedCaches } from "./seed-cache";
import { BUTTONS, MENUS } from "./seed-data";
import {
  assertSeedAllowed,
  buildSequenceSyncSql,
  cleanObsoleteMenus,
  upsertSeedMenu,
} from "./seed-lib";

const prisma = new PrismaClient();

/**
 * 同步自增序列到当前最大值（可重复执行）
 *
 * seed 使用显式主键 upsert，PostgreSQL 序列不会自动前进；不同步会导致首次
 * create 与种子 ID 冲突（P2002 被误报为业务唯一键冲突）。
 *
 * 独立成步骤的原因：此前它位于菜单事务内部，前一事务（部门/角色/用户）已提交
 * 而菜单事务失败时序列未推进，重跑前首次 create 仍会撞 ID。现在放在两个事务
 * 都成功之后执行，且自身幂等，中途失败只需重跑 seed。
 *
 * 注意：setval 与在线写入存在竞态，执行 seed 前必须停止 API 写入；
 * 两参数 setval 等价于 is_called=true，下一次 nextval 返回 MAX+1。
 */
async function syncSequences(): Promise<void> {
  const sequenceTargets = [
    ["sys_dept", "dept_id"],
    ["sys_role", "role_id"],
    ["sys_user", "user_id"],
    ["sys_menu", "menu_id"],
  ] as const;

  for (const [table, column] of sequenceTargets) {
    await prisma.$queryRawUnsafe(buildSequenceSyncSql(table, column));
  }
}

async function main() {
  const adminPassword = assertSeedAllowed();
  const hashedPassword = await bcrypt.hash(adminPassword, BCRYPT_SALT_ROUNDS);
  // 默认不覆盖已有 admin 密码；显式开启后轮换并撤销旧会话
  const rotateAdminPassword =
    process.env["SEED_ROTATE_ADMIN_PASSWORD"] === "true";

  // 部门/角色/用户写入第一个事务；菜单因树 advisory lock 单独一个事务。
  // 任一步失败都会留下可重跑的中途状态（seed 全程使用显式主键 upsert），
  // 重新执行 seed 即可收敛，不会产生重复数据。
  await prisma.$transaction(
    async (tx) => {
      // ── 部门 ──
      const depts = [
        {
          deptId: 1,
          parentId: BigInt(0),
          ancestors: "0",
          deptName: "Uniplate科技",
          orderNum: 0,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 2,
          parentId: BigInt(1),
          ancestors: "0,1",
          deptName: "深圳总公司",
          orderNum: 1,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 3,
          parentId: BigInt(1),
          ancestors: "0,1",
          deptName: "长沙分公司",
          orderNum: 2,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 4,
          parentId: BigInt(2),
          ancestors: "0,1,2",
          deptName: "研发部门",
          orderNum: 1,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 5,
          parentId: BigInt(2),
          ancestors: "0,1,2",
          deptName: "市场部门",
          orderNum: 2,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 6,
          parentId: BigInt(2),
          ancestors: "0,1,2",
          deptName: "测试部门",
          orderNum: 3,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 7,
          parentId: BigInt(2),
          ancestors: "0,1,2",
          deptName: "财务部门",
          orderNum: 4,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
        {
          deptId: 8,
          parentId: BigInt(2),
          ancestors: "0,1,2",
          deptName: "运维部门",
          orderNum: 5,
          leaderName: "admin",
          phone: "15888888888",
          email: "admin@uniplate.com",
          status: 1,
        },
      ];
      for (const dept of depts) {
        // 软删除种子部门后，管理员可能在同一父部门下新建同名部门。
        // 此时按主键复活旧行会撞 (parent_id, dept_name) 部分唯一索引，
        // seed 无法收敛。先检测并给出可执行的合并指引，避免裸 P2002。
        const activeSameName = await tx.sysDept.findFirst({
          where: {
            parentId: dept.parentId,
            deptName: dept.deptName,
            deletedAt: null,
            deptId: { not: BigInt(dept.deptId) },
          },
          select: { deptId: true },
        });
        if (activeSameName) {
          throw new Error(
            `seed 冲突：部门「${dept.deptName}」在父部门 ${String(dept.parentId)} 下已存在活跃记录 ` +
              `ID=${String(activeSameName.deptId)}（种子 ID=${dept.deptId}）。` +
              "请先删除或重命名其中一条，或手工合并后重跑 seed。",
          );
        }

        // 显式复活被软删除的种子部门并同步基线字段：空 update 会让
        // seed 打印成功，但 admin 的 dept_id 仍指向已删除部门，
        // scope=3/4 的用户数据范围会解析为空。
        const { deptId, ...deptData } = dept;
        await tx.sysDept.upsert({
          where: { deptId },
          update: { ...deptData, deletedAt: null },
          create: dept,
        });
      }

      // ── 角色 ──
      // 与部门同理：软删种子角色后新建同名 roleKey，按主键复活会撞
      // sys_role_role_key_active_key。先检测并给出处理指引。
      for (const role of [
        { roleId: 1, roleKey: "admin" },
        { roleId: 2, roleKey: "common" },
      ]) {
        const activeSameKey = await tx.sysRole.findFirst({
          where: {
            roleKey: role.roleKey,
            deletedAt: null,
            roleId: { not: BigInt(role.roleId) },
          },
          select: { roleId: true },
        });
        if (activeSameKey) {
          throw new Error(
            `seed 冲突：角色标识「${role.roleKey}」已存在活跃记录 ID=${String(activeSameKey.roleId)}` +
              `（种子 ID=${role.roleId}）。请先删除或重命名其中一条，或手工合并后重跑 seed。`,
          );
        }
      }

      // 显式复活被软删除的种子角色并恢复启用状态，否则 seed 会“成功”
      // 但管理员实际拿不到角色/权限。
      await tx.sysRole.upsert({
        where: { roleId: 1 },
        update: { isSystem: true, deletedAt: null, status: 1 },
        create: {
          roleId: 1,
          roleName: "超级管理员",
          roleKey: "admin",
          roleSort: 1,
          dataScope: 1,
          status: 1,
          isSystem: true,
        },
      });

      await tx.sysRole.upsert({
        where: { roleId: 2 },
        update: { deletedAt: null, status: 1 },
        create: {
          roleId: 2,
          roleName: "普通角色",
          roleKey: "common",
          roleSort: 3,
          dataScope: 2,
          status: 1,
        },
      });

      // ── 用户 ──
      await tx.sysUser.upsert({
        where: { userId: 1 },
        update: {
          deletedAt: null,
          status: 1,
          isAdmin: true,
          ...(rotateAdminPassword
            ? {
                password: hashedPassword,
                mustChangePassword:
                  process.env["SEED_ADMIN_MUST_CHANGE_PASSWORD"] === "true",
                refreshTokenHash: null,
                authVersion: { increment: 1 },
              }
            : {}),
        },
        create: {
          userId: 1,
          username: "admin",
          nickname: "管理员",
          password: hashedPassword,
          status: 1,
          isAdmin: true,
          mustChangePassword:
            process.env["SEED_ADMIN_MUST_CHANGE_PASSWORD"] === "true",
        },
      });

      await tx.sysUserRole.upsert({
        where: { userId_roleId: { userId: 1, roleId: 1 } },
        update: {},
        create: { userId: 1, roleId: 1 },
      });

      // ── 提交前断言：管理员基础数据必须可用 ──
      const activeAdmin = await tx.sysUser.findFirst({
        where: { userId: 1, deletedAt: null, status: 1 },
        select: { userId: true },
      });
      const activeAdminRole = await tx.sysRole.findFirst({
        where: { roleId: 1, deletedAt: null, status: 1 },
        select: { roleId: true },
      });
      const adminRoleLink = await tx.sysUserRole.findUnique({
        where: { userId_roleId: { userId: 1, roleId: 1 } },
        select: { roleId: true },
      });
      if (!activeAdmin || !activeAdminRole || !adminRoleLink) {
        throw new Error("seed 失败：admin 用户/角色未处于可用状态");
      }
    },
    { timeout: 60_000, maxWait: 10_000 },
  );

  // 菜单单独一个事务：部门树与菜单树的 STATEMENT 级 advisory lock 会
  // 持有到事务提交，放在同一事务里会让 API 在线时的树写入被长时间阻塞。
  await prisma.$transaction(
    async (tx) => {
      // ── 菜单 ──
      // idMap: 基线 ID -> 目标库实际 ID（旧库可能不是同一主键）
      const idMap = new Map<number, bigint>();
      for (const menu of MENUS) {
        const parentId =
          menu.parentId === 0 ? BigInt(0) : idMap.get(menu.parentId);
        if (menu.parentId !== 0 && parentId === undefined) {
          throw new Error(`seed 菜单父节点缺失: ${menu.menuName}`);
        }
        const actualId = await upsertSeedMenu(
          tx,
          {
            seedId: menu.menuId,
            menuName: menu.menuName,
            menuType: menu.menuType,
            orderNum: menu.orderNum,
            parentId: menu.parentId,
            path: menu.path,
            permission: menu.permission,
            status: menu.status,
            metaInfo: menu.metaInfo,
            matchSeedId: true,
          },
          parentId ?? BigInt(0),
        );
        idMap.set(menu.menuId, actualId);
      }

      // ── 按钮级权限 ──
      const reservedButtonIds = new Set(
        BUTTONS.flatMap((btn) =>
          btn.menuId === undefined ? [] : [btn.menuId],
        ),
      );
      let autoButtonId = 100;
      for (const btn of BUTTONS) {
        while (reservedButtonIds.has(autoButtonId)) {
          autoButtonId += 1;
        }
        const seedId = btn.menuId ?? autoButtonId++;
        const parentId = idMap.get(btn.parentId);
        if (parentId === undefined) {
          throw new Error(`seed 按钮父菜单缺失: ${btn.menuName}`);
        }
        const actualId = await upsertSeedMenu(
          tx,
          {
            seedId,
            menuName: btn.menuName,
            menuType: 2,
            orderNum: btn.orderNum,
            parentId: btn.parentId,
            path: null,
            permission: btn.permission,
            status: 1,
            metaInfo: "{}",
            // 自动分配的按钮 ID 可能撞上旧库自定义菜单：只按 permission 匹配
            matchSeedId: btn.menuId !== undefined,
          },
          parentId,
        );
        idMap.set(seedId, actualId);
      }

      // ── 清理已下线的演示菜单（系统监控 / 系统工具）──
      // 仅在显式开启时按 path/permission 匹配清理，避免旧库残留 404 链接。
      await cleanObsoleteMenus(tx);

      // ── 角色-菜单关联（超级管理员拥有全部基线菜单权限）──
      const allMenuIds = [...new Set([...idMap.values()])];
      for (const menuId of allMenuIds) {
        await tx.sysRoleMenu.upsert({
          where: { roleId_menuId: { roleId: 1, menuId } },
          update: {},
          create: { roleId: 1, menuId },
        });
      }

      // ── 提交前断言：菜单授权必须完整 ──
      const grantedCount = await tx.sysRoleMenu.count({
        where: { roleId: 1, menuId: { in: allMenuIds } },
      });
      if (grantedCount < allMenuIds.length) {
        throw new Error("seed 失败：超级管理员菜单授权不完整");
      }
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  // 两个事务都成功后再同步序列：放在任一事务内都会让失败时序列留旧值。
  await syncSequences();

  // 事务提交后再清缓存，避免回滚时缓存已被误删
  await invalidateSeedCaches();

  console.log(
    "Seed completed: admin user, roles, menus, and permissions created",
  );
}

main()
  .catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
