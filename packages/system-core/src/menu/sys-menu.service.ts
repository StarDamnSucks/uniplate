/**
 * @file 菜单管理服务
 *
 * 提供菜单 CRUD 和树形结构构建功能。
 * 菜单数据以扁平列表存储，查询时动态构建为树形结构。
 */

import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { CacheHelper } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { RbacCacheService, type MenuCacheField } from "../rbac/rbac-cache.service";
import { REDIS_KEYS, CACHE_TTL } from "@uniplate/server-core";
import { pickDefined } from "@uniplate/server-core";
import {
  findOrThrow,
  handlePrismaError,
  softRemove,
} from "@uniplate/server-core";
import type {
  CurrentUser,
  DtoConforms,
  Expect,
} from "@uniplate/server-core";
import {
  filterActiveMenuTree,
  filterMenuTree,
} from "./menu-tree";
import {
  MENU_SELECT,
  toMenuTree,
  type MenuTreeNode,
} from "./menu-read-model";
import { findUserRoleIds } from "../rbac/queries/role-membership-query";
import { CreateMenuDto } from "./dto/create-menu.dto";
import { UpdateMenuDto } from "./dto/update-menu.dto";
import type { MenuResponseDto } from "./dto/menu-response.dto";

/**
 * 按 P2002 冲突目标区分菜单唯一键文案
 *
 * path 有单独的部分唯一索引（未删除菜单唯一），
 * 不能统一报成「权限标识已存在」。
 */
function menuUniqueMessage(targets: string[]): string | undefined {
  const joined = targets.join(" ").toLowerCase();
  if (joined.includes("path")) return "菜单路径已存在";
  if (joined.includes("permission")) return "权限标识已存在";
  return undefined;
}

/**
 * 菜单树最大深度
 *
 * 数据库触发器只保证父子存在且无环，不限制层级。这里用一个远高于正常
 * 后台菜单（通常 ≤ 5 层）的宽松上限兜底：脏数据形成超长链时直接拒绝
 * 移动，而不是把校验拖成无界查询。超限是数据问题，不是正常业务层级。
 */
const MAX_MENU_DEPTH = 64;

@Injectable()
export class SysMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
    private readonly rbacCache: RbacCacheService,
  ) {}

  /**
   * 获取菜单树事务级 advisory lock
   *
   * 与 sys_menu 的 STATEMENT 级触发器使用同一锁键，必须在任何行锁之前
   * 获取，串行化父子校验、类型切换与删除等菜单树写入。
   *
   * @param tx - Prisma 事务客户端
   */
  private async lockMenuTree(tx: Prisma.TransactionClient): Promise<void> {
    // 显式 lock_timeout，避免并发写树时无限等待；包一层子查询是因为
    // pg_advisory_xact_lock 返回 void，Prisma 无法反序列化。
    await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS applied`;
    await tx.$queryRaw`
      SELECT 1 AS locked
      FROM (SELECT pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint)) AS lock
    `;
  }

  /**
   * 获取菜单树
   *
   * 查询所有已启用的菜单，通过 buildTree 基于 parentId 构建层级结构，
   * 然后过滤掉按钮类型（menuType=2），仅保留目录和菜单页面。
   *
   * 重要：先查全部数据再构建树，确保 parentId 层级关系完整。
   * 如果先按 menuType 过滤，父节点可能被排除，导致子节点变成孤儿。
   *
   * @param query - 可选查询参数，支持 menuType 过滤
   *   menuType: 0=目录, 1=菜单, 2=按钮
   * @param user - 当前登录用户（用于按角色过滤，必填）
   * @returns 嵌套的菜单树数组
   */
  async tree(query: { menuType?: number } | undefined, user: CurrentUser) {
    // 缓存「未过滤」的完整树（含停用节点），再按请求做剔除与类型过滤。
    // 若把 status=1 放进查询，停用父目录的启用子节点会变成孤儿并被
    // buildTree 提升为根节点，前端侧栏会多出顶级入口。
    const fullTree = await this.cache.getOrSetVersioned<MenuTreeNode[]>(
      REDIS_KEYS.CACHE_MENUS_TREE,
      REDIS_KEYS.CACHE_MENUS_VERSION,
      async () => {
        // 软删除扩展自动过滤已删除记录
        const menus = await this.prisma.sysMenu.findMany({
          select: MENU_SELECT,
          orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
        });
        return toMenuTree(menus);
      },
      CACHE_TTL.MENUS_TREE,
    );

    // 先剔除停用节点及其子树，再过滤按钮类型
    const activeTree = filterActiveMenuTree(fullTree);
    const tree =
      query?.menuType !== undefined
        ? filterMenuTree(activeTree, Number(query.menuType))
        : filterMenuTree(activeTree, undefined, true);

    // L24: 必填参数，避免调用方漏传时静默退化为「全量菜单」
    if (user.isAdmin) return tree;

    // 以数据库中的实时角色关联为准，避免 JWT 中 roleIds 在角色撤销后
    // 最长 15 分钟内仍显示旧菜单（接口鉴权本身已按 DB 权限执行）。
    const roleIds = await findUserRoleIds(this.prisma, BigInt(user.id));
    return this.filterTreeByRoles(
      tree,
      roleIds.map((roleId) => String(roleId)),
    );
  }

  /**
   * 获取管理用的全量菜单树
   *
   * 与 {@link tree} 不同，这里不做任何状态或类型过滤：
   * - 包含已停用菜单，保证管理页可以重新启用；
   * - 包含按钮类型菜单，保证按钮权限可以被编辑和分配。
   *
   * 仅供菜单管理页与角色授权弹窗使用，调用方需具备菜单查看或角色授权权限。
   *
   * @returns 包含全部菜单的嵌套树数组
   */
  async listAll() {
    return this.cache.getOrSetVersioned<MenuTreeNode[]>(
      REDIS_KEYS.CACHE_MENUS_ALL,
      REDIS_KEYS.CACHE_MENUS_VERSION,
      async () => {
        // 软删除扩展自动过滤已删除记录
        const menus = await this.prisma.sysMenu.findMany({
          select: MENU_SELECT,
          orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
        });

        return toMenuTree(menus);
      },
      CACHE_TTL.MENUS_TREE,
    );
  }

  /**
   * 按角色菜单过滤树
   *
   * 保留角色被授权的节点及其祖先节点，未授权节点（包括其子树）全部移除。
   *
   * @param tree - 完整菜单树
   * @param roleIds - 当前用户角色 ID 列表
   * @returns 过滤后的菜单树
   */
  private async filterTreeByRoles(
    tree: MenuTreeNode[],
    roleIds: string[],
  ): Promise<MenuTreeNode[]> {
    if (roleIds.length === 0) return [];

    // 停用/已删除角色不参与菜单授权
    const activeRoles = await this.prisma.sysRole.findMany({
      where: {
        roleId: { in: roleIds.map((id) => BigInt(id)) },
        status: 1,
      },
      select: { roleId: true },
    });
    if (activeRoles.length === 0) return [];

    const roleMenus = await this.prisma.sysRoleMenu.findMany({
      where: { roleId: { in: activeRoles.map((role) => role.roleId) } },
      select: { menuId: true },
    });
    const allowedIds = new Set(roleMenus.map((item) => String(item.menuId)));

    const filter = (nodes: MenuTreeNode[]): MenuTreeNode[] =>
      nodes.flatMap((node) => {
        const children = node.children ? filter(node.children) : [];
        if (allowedIds.has(node.menuId) || children.length > 0) {
          return [{ ...node, children }];
        }
        return [];
      });

    return filter(tree);
  }

  /**
   * 创建菜单
   *
   * 权限标识决定接口鉴权结果，路由路径与元信息影响前端导航入口，
   * 状态和菜单类型也会改变菜单的展示与授权语义；非超级管理员只能创建
   * 使用默认值的目录菜单，不能通过 create 写入这些敏感字段（与 update
   * 只允许维护展示性字段的边界保持一致）。
   *
   * @param data - 菜单数据
   * @param currentUser - 当前登录用户
   * @returns 创建的菜单对象
   */
  async create(data: CreateMenuDto, currentUser: CurrentUser) {
    if (!currentUser.isAdmin) {
      if (data.permission) {
        throw new ForbiddenException({ code: ERROR_CODES.MENU_FORBIDDEN, message: "仅超级管理员可设置菜单权限标识" });
      }
      const sensitiveFields = [
        data.path !== undefined &&
          (data.path ?? "").trim() !== "" &&
          "path",
        data.menuType !== undefined && data.menuType !== 0 && "menuType",
        data.status !== undefined && data.status !== 1 && "status",
        data.metaInfo !== undefined &&
          data.metaInfo.trim() !== "" &&
          data.metaInfo.trim() !== "{}" &&
          "metaInfo",
      ].filter((field): field is string => Boolean(field));
      if (sensitiveFields.length > 0) {
        throw new ForbiddenException({
          code: ERROR_CODES.MENU_FORBIDDEN,
          message: `仅超级管理员可设置菜单的 ${sensitiveFields.join("/")}`,
        });
      }
    }

    // H1: 先写库，成功后再删缓存，避免 TOCTOU 竞态
    let result;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // 父节点校验与插入必须在同一树锁事务内：否则并发把父节点改成
        // 按钮/停用或删除后，这里仍会按旧状态插入子菜单。
        await this.lockMenuTree(tx);

        // 校验父菜单是否存在（parentId 为 "0" 或 undefined 表示顶级菜单）
        if (data.parentId && data.parentId !== "0") {
          const parent = await tx.sysMenu.findUnique({
            where: { menuId: BigInt(data.parentId) },
          });
          if (!parent) {
            throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "父菜单不存在" });
          }
          if (parent.menuType === 2) {
            throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "按钮类型菜单不能作为父节点" });
          }
          if (parent.status !== 1) {
            throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "父菜单已停用，不能在其下创建子菜单" });
          }
        }

        return tx.sysMenu.create({
          data: {
            menuName: data.menuName,
            menuType: data.menuType ?? 0,
            orderNum: data.orderNum ?? 0,
            routerName: data.routerName || "",
            parentId: BigInt(data.parentId || "0"),
            ...(data.path !== undefined ? { path: data.path } : {}),
            ...(data.permission !== undefined ? { permission: data.permission } : {}),
            metaInfo: data.metaInfo || "{}",
            status: data.status ?? 1,
            ...(data.remark !== undefined ? { remark: data.remark } : {}),
          },
        });
      });
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "权限标识已存在",
        uniqueMessageFor: menuUniqueMessage,
      });
    }
    await this.rbacCache.invalidateFor({
      entity: "menu",
      fields: ["tree"],
    });
    return result;
  }

  /**
   * 更新菜单
   *
   * 非超级管理员只能维护展示性字段：权限标识、状态、类型、路由路径、
   * 父级和元信息都会影响 RBAC 或前端入口，必须由超级管理员修改，避免
   * 持有 system:menu:edit 的角色改写自己已挂载菜单后提权或投放导航入口。
   * 读取、校验与写入都在同一菜单树锁事务内完成，避免并发修改父节点
   * 状态或类型后仍挂入子菜单。
   *
   * @param id - 菜单ID
   * @param data - 更新数据
   * @param currentUser - 当前登录用户
   * @returns 更新后的菜单对象
   */
  async update(id: bigint, data: UpdateMenuDto, currentUser: CurrentUser) {
    // H1: 先写库，成功后再删缓存，避免 TOCTOU 竞态
    let result;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // 所有更新路径都必须持树锁：纯字段更新也可能停用父节点或改成
        // 按钮类型，必须与 create/remove/移动在同一临界区串行化。
        await this.lockMenuTree(tx);

        // 拿锁后再读取目标菜单，权限判断与状态分支都基于最新数据；
        // 先确认菜单存在，避免菜单不存在时误报“父菜单不存在”。
        const existing = await findOrThrow(
          (args: Prisma.SysMenuFindUniqueArgs) =>
            tx.sysMenu.findUnique(args),
          { menuId: id },
          "菜单",
          undefined,
          ERROR_CODES.MENU_NOT_FOUND,
        );

        if (!currentUser.isAdmin) {
          // 与删除保持同一归属边界：非超管只能修改自己创建的菜单，
          // 否则持有 system:menu:edit 的账号可以改名/改排序他人菜单。
          const createdBySelf =
            existing.creatorId != null &&
            String(existing.creatorId) === currentUser.id;
          if (!createdBySelf) {
            throw new ForbiddenException({ code: ERROR_CODES.MENU_FORBIDDEN, message: "仅超级管理员可修改该菜单" });
          }

          const changedSensitiveFields = [
            data.permission !== undefined &&
              (data.permission ?? null) !== (existing.permission ?? null) &&
              "permission",
            data.status !== undefined &&
              data.status !== existing.status &&
              "status",
            data.menuType !== undefined &&
              data.menuType !== existing.menuType &&
              "menuType",
            data.path !== undefined &&
              (data.path ?? null) !== (existing.path ?? null) &&
              "path",
            data.metaInfo !== undefined &&
              (data.metaInfo ?? null) !== (existing.metaInfo ?? null) &&
              "metaInfo",
            data.parentId !== undefined &&
              String(data.parentId) !== String(existing.parentId) &&
              "parentId",
          ].filter((field): field is string => Boolean(field));
          if (changedSensitiveFields.length > 0) {
            throw new ForbiddenException({ code: ERROR_CODES.MENU_FORBIDDEN, message: `仅超级管理员可修改菜单的 ${changedSensitiveFields.join("/")}` });
          }
        }

        // 显式提取允许更新的字段，防止批量赋值攻击
        const updateData = pickDefined(data, [
          "menuName",
          "menuType",
          "orderNum",
          "routerName",
        ]) as Prisma.SysMenuUpdateInput;

        if (data.parentId !== undefined) {
          if (data.parentId === null) {
            throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "父菜单ID不能为 null" });
          }
          const newParentId = BigInt(data.parentId);

          // 父节点状态/类型与循环引用校验必须使用持锁后的事务客户端。
          await this.validateMenuMove(tx, id, newParentId);

          updateData.parentId = newParentId;
        }
        // 剩余字段也使用 pickDefined 统一提取
        Object.assign(
          updateData,
          pickDefined(data, [
            "path",
            "permission",
            "metaInfo",
            "status",
            "remark",
          ]),
        );

        if (data.menuType === 2 && existing.menuType !== 2) {
          // 目录/菜单改为按钮前，必须在树锁事务内确认没有子菜单：
          // 按钮不能作为父节点，否则会留下无法再移动子菜单的按钮父容器。
          const childMenuCount = await tx.sysMenu.count({
            where: { parentId: id },
          });
          if (childMenuCount > 0) {
            throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "存在子菜单，不能改为按钮类型" });
          }
        }

        return tx.sysMenu.update({
          where: { menuId: id },
          data: updateData,
        });
      });
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "权限标识已存在",
        uniqueMessageFor: menuUniqueMessage,
      });
    }
    // 权限标识或启用状态变更会影响已缓存的用户权限集合，
    // 必须立即失效，否则最长 5 分钟内仍会按旧权限放行。
    const fields: MenuCacheField[] =
      data.permission !== undefined || data.status !== undefined
        ? ["permissions"]
        : ["tree"];
    await this.rbacCache.invalidateFor({ entity: "menu", id, fields });

    return result;
  }

  /**
   * 删除菜单（逻辑删除）
   *
   * 删除前检查是否存在子菜单或关联角色。
   * 非超管只能删除自己创建且不含权限标识的菜单：删除带 permission
   * 的菜单会让相关角色后续授权失效，且系统没有恢复入口。
   *
   * @param id - 菜单ID
   * @param currentUser - 当前登录用户
   * @returns 更新后的菜单对象
   */
  async remove(id: bigint, currentUser: CurrentUser) {
    const existing = await findOrThrow(
      (args: Prisma.SysMenuFindUniqueArgs) =>
        this.prisma.sysMenu.findUnique(args),
      { menuId: id },
      "菜单",
      undefined,
      ERROR_CODES.MENU_NOT_FOUND,
    );

    if (!currentUser.isAdmin) {
      const createdBySelf =
        existing.creatorId != null &&
        String(existing.creatorId) === currentUser.id;
      const hasPermission = (existing.permission ?? "").trim() !== "";
      if (!createdBySelf || hasPermission) {
        throw new ForbiddenException({ code: ERROR_CODES.MENU_FORBIDDEN, message: "仅超级管理员可删除该菜单" });
      }
    }

    const result = await this.prisma
      .$transaction(async (tx) => {
        // 与菜单树触发器的 advisory lock 一致：计数与删除在同一临界区内，
        // 避免「计数为 0 → 并发插入子菜单/角色关联 → 删除父菜单」留下孤儿。
        await this.lockMenuTree(tx);

        // 锁定菜单行，与 assignMenus 的 FOR SHARE 串行化：
        // 否则「roleMenuCount=0 → 并发分配角色菜单 → 软删」会留下指向已软删菜单的孤儿 role_menu。
        const lockedMenus = await tx.$queryRaw<Array<{ menu_id: bigint }>>`
          SELECT menu_id
          FROM sys_menu
          WHERE menu_id = ${id}
            AND deleted_at IS NULL
          FOR UPDATE
        `;
        if (lockedMenus.length === 0) {
          throw new NotFoundException({ code: ERROR_CODES.MENU_NOT_FOUND, message: "菜单不存在" });
        }

        // 检查是否有子菜单
        const childMenuCount = await tx.sysMenu.count({
          where: { parentId: id },
        });
        if (childMenuCount > 0) {
          throw new ConflictException({ code: ERROR_CODES.MENU_CONFLICT, message: `有 ${childMenuCount} 个子菜单，请先删除子菜单` });
        }

        // 检查是否被角色关联
        const roleMenuCount = await tx.sysRoleMenu.count({
          where: { menuId: id },
        });
        if (roleMenuCount > 0) {
          throw new ConflictException({ code: ERROR_CODES.MENU_CONFLICT, message: `有 ${roleMenuCount} 个角色关联此菜单，无法删除` });
        }

        return softRemove(
          (args: Prisma.SysMenuUpdateArgs) => tx.sysMenu.update(args),
          { menuId: id },
          "菜单",
        );
      })
      .catch((e: unknown) =>
        handlePrismaError(e, { notFoundMessage: "菜单不存在" }),
      );
    // H1: 先写库，成功后再清除缓存，避免 TOCTOU 竞态
    await this.rbacCache.invalidateFor({ entity: "menu", id, fields: ["tree"] });

    return result;
  }

  /**
   * 校验菜单移动操作，防止循环引用并限制层级深度
   *
   * 用一条递归 CTE 取回目标父节点的整条祖先链（含自身），
   * 不再沿链逐个 findUnique（深度越大查询次数越多）：
   * - 目标父节点必须存在，且是可挂载子节点的目录/菜单、处于启用状态
   * - 祖先链中不能出现当前菜单（否则是把菜单移到自己的子孙下）
   * - 移动后的层级（祖先链长度 + 1）不能超过 {@link MAX_MENU_DEPTH}；超限时直接
   *   拒绝而不是静默截断，避免「超过上限的合法层级跳过后半段校验」被脏数据利用
   * - `CYCLE` 子句兜住脏数据形成的环，避免递归无限展开
   *
   * @param tx - 持有菜单树 advisory lock 的事务客户端
   * @param id - 当前菜单ID
   * @param newParentId - 目标父菜单ID
   * @throws BadRequestException 当父菜单是自身或子孙、层级超限、父节点不可用时抛出
   */
  private async validateMenuMove(
    tx: Prisma.TransactionClient,
    id: bigint,
    newParentId: bigint,
  ): Promise<void> {
    if (newParentId === id) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能将菜单设为自身的子菜单" });
    }

    // 根节点（0n）无循环引用问题
    if (newParentId === 0n) return;

    // 深度条件放在递归项上：最多展开 MAX_MENU_DEPTH 行。
    // 祖先行数 + 1 就是移动后菜单的层级，因此行数达到上限即拒绝。
    const ancestors = await tx.$queryRaw<
      Array<{
        menu_id: bigint;
        parent_id: bigint;
        menu_type: number;
        status: number;
        depth: number;
        is_cycle: boolean;
      }>
    >(Prisma.sql`
      WITH RECURSIVE ancestors AS (
        SELECT menu_id, parent_id, menu_type, status, 1 AS depth
        FROM sys_menu
        WHERE menu_id = ${newParentId} AND deleted_at IS NULL
        UNION ALL
        SELECT m.menu_id, m.parent_id, m.menu_type, m.status, a.depth + 1
        FROM sys_menu m
        INNER JOIN ancestors a ON m.menu_id = a.parent_id
        WHERE m.deleted_at IS NULL
          AND a.parent_id <> 0
          AND a.depth < ${MAX_MENU_DEPTH}
      ) CYCLE menu_id SET is_cycle USING path
      SELECT menu_id, parent_id, menu_type, status, depth, is_cycle
      FROM ancestors
      ORDER BY depth
    `);

    const first = ancestors[0];
    if (!first) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "父菜单不存在" });
    }
    // 目标父节点必须是可挂载子节点的目录/菜单，且处于启用状态；
    // 前端会剪枝，但直接调 API 不能绕过。
    if (first.menu_type === 2) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能把菜单移动到按钮类型节点下" });
    }
    if (first.status !== 1) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能把菜单移动到已停用的父菜单下" });
    }
    if (ancestors.some((row) => String(row.menu_id) === String(id))) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能将菜单移到自己的子孙菜单下" });
    }
    if (ancestors.some((row) => row.is_cycle)) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "菜单层级存在循环引用，请先修复数据" });
    }
    if (ancestors.length >= MAX_MENU_DEPTH) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: `菜单层级超过上限（${MAX_MENU_DEPTH}），请先整理菜单树` });
    }
  }
}

/** 编译期断言：菜单树与增删改的实际返回类型必须与响应 DTO 一致 */
type _MenuTreeReturnMatchesDto = Expect<
  DtoConforms<Awaited<ReturnType<SysMenuService["tree"]>>[number], MenuResponseDto>
>;
type _MenuListAllReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysMenuService["listAll"]>>[number],
    MenuResponseDto
  >
>;
type _MenuCreateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysMenuService["create"]>>,
    Omit<MenuResponseDto, "children">
  >
>;
type _MenuUpdateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysMenuService["update"]>>,
    Omit<MenuResponseDto, "children">
  >
>;
type _MenuRemoveReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysMenuService["remove"]>>,
    Omit<MenuResponseDto, "children">
  >
>;
