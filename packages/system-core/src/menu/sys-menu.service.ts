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
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { buildTree } from "@uniplate/server-core";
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
import type { CurrentUser } from "@uniplate/server-core";
import {
  filterActiveMenuTree,
  filterMenuTree,
  MenuTreeNode,
} from "./menu-tree";
import { CreateMenuDto } from "./dto/create-menu.dto";
import { UpdateMenuDto } from "./dto/update-menu.dto";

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

@Injectable()
export class SysMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
    private readonly rbacCache: RbacCacheService,
  ) {}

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
          orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
        });
        return buildTree(menus, "menuId") as MenuTreeNode[];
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
    const userRoles = await this.prisma.sysUserRole.findMany({
      where: { userId: BigInt(user.id) },
      select: { roleId: true },
    });
    return this.filterTreeByRoles(
      tree,
      userRoles.map((item) => String(item.roleId)),
    );
  }

  /**
   * 获取管理用的全量菜单树
   *
   * 与 {@link tree} 不同，这里不做任何状态或类型过滤：
   * - 包含已停用菜单，保证管理页可以重新启用；
   * - 包含按钮类型菜单，保证按钮权限可以被编辑和分配。
   *
   * 仅供菜单管理页与角色授权弹窗使用，调用方需具备菜单或角色查看权限。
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
          orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
        });

        return buildTree(menus, "menuId") as MenuTreeNode[];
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
        if (allowedIds.has(String(node.menuId)) || children.length > 0) {
          return [{ ...node, children }];
        }
        return [];
      });

    return filter(tree);
  }

  /**
   * 创建菜单
   *
   * 权限标识决定接口鉴权结果，非超级管理员不能通过新建菜单写入任意权限码。
   *
   * @param data - 菜单数据
   * @param currentUser - 当前登录用户
   * @returns 创建的菜单对象
   */
  async create(data: CreateMenuDto, currentUser: CurrentUser) {
    if (!currentUser.isAdmin && data.permission) {
      throw new ForbiddenException({ code: ERROR_CODES.MENU_FORBIDDEN, message: "仅超级管理员可设置菜单权限标识" });
    }

    // 校验父菜单是否存在（parentId 为 "0" 或 undefined 表示顶级菜单）
    if (data.parentId && data.parentId !== "0") {
      const parent = await this.prisma.sysMenu.findUnique({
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

    // H1: 先写库，成功后再删缓存，避免 TOCTOU 竞态
    let result;
    try {
      result = await this.prisma.sysMenu.create({
        data: {
          menuName: data.menuName,
          menuType: data.menuType ?? 0,
          orderNum: data.orderNum ?? 0,
          routerName: data.routerName || "",
          parentId: BigInt(data.parentId || "0"),
          path: data.path,
          permission: data.permission,
          metaInfo: data.metaInfo || "{}",
          status: data.status ?? 1,
          remark: data.remark,
        },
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
   * 非超级管理员只能维护展示性字段：权限标识、状态、类型和路由路径
   * 都会影响 RBAC 或前端入口，必须由超级管理员修改，避免持有
   * system:menu:edit 的角色改写自己已挂载菜单的 permission 后提权。
   *
   * @param id - 菜单ID
   * @param data - 更新数据
   * @param currentUser - 当前登录用户
   * @returns 更新后的菜单对象
   */
  async update(id: bigint, data: UpdateMenuDto, currentUser: CurrentUser) {
    // 先确认菜单存在，避免菜单不存在时误报“父菜单不存在”
    const existing = await findOrThrow(
      (args) => this.prisma.sysMenu.findUnique(args),
      { menuId: id },
      "菜单",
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

      // 防止将菜单设为自身的子菜单或子孙菜单（循环引用检测）
      await this.validateMenuMove(id, newParentId);

      updateData.parentId = newParentId;
    }
    // 剩余字段也使用 pickDefined 统一提取
    Object.assign(
      updateData,
      pickDefined(data, ["path", "permission", "metaInfo", "status", "remark"]),
    );

    // H1: 先写库，成功后再删缓存，避免 TOCTOU 竞态
    let result;
    try {
      result = await this.prisma.sysMenu.update({
        where: { menuId: id },
        data: updateData,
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
      (args) => this.prisma.sysMenu.findUnique(args),
      { menuId: id },
      "菜单",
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
        // 与 dept 一致：显式 lock_timeout，避免并发写树下无限等待；
        // 包一层子查询是因为 pg_advisory_xact_lock 返回 void，Prisma 无法反序列化。
        await tx.$queryRaw`SELECT set_config('lock_timeout', '5s', true) AS applied`;
        await tx.$queryRaw`
          SELECT 1 AS locked
          FROM (SELECT pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint)) AS lock
        `;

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
          (args) => tx.sysMenu.update(args),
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
   * 校验菜单移动操作，防止循环引用
   *
   * 检查目标 parentId 是否为菜单自身或其子孙节点，
   * 避免形成循环引用导致树结构损坏
   *
   * @param id - 当前菜单ID
   * @param newParentId - 目标父菜单ID
   * @throws BadRequestException 当父菜单是自身或子孙时抛出
   */
  private async validateMenuMove(
    id: bigint,
    newParentId: bigint,
  ): Promise<void> {
    if (newParentId === id) {
      throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能将菜单设为自身的子菜单" });
    }

    // 根节点（0n）无循环引用问题
    if (newParentId === 0n) return;

    // 遍历祖先链，检查 target 是否在当前菜单的子孙中。
    // 使用 visited 防止脏数据形成环导致死循环，不设置固定深度上限，
    // 否则超过上限的合法层级会跳过后半段校验。
    let currentId = newParentId;
    const visited = new Set<string>();
    let isFirst = true;
    while (currentId !== 0n) {
      const currentIdStr = String(currentId);
      if (visited.has(currentIdStr)) break;
      visited.add(currentIdStr);

      const parent = await this.prisma.sysMenu.findUnique({
        where: { menuId: currentId },
        select: { parentId: true, menuType: true, status: true },
      });
      if (!parent) {
        // 第一个节点即目标父菜单：必须存在
        if (isFirst) {
          throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "父菜单不存在" });
        }
        break;
      }
      if (isFirst) {
        // 目标父节点必须是可挂载子节点的目录/菜单，且处于启用状态；
        // 前端会剪枝，但直接调 API 不能绕过。
        if (parent.menuType === 2) {
          throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能把菜单移动到按钮类型节点下" });
        }
        if (parent.status !== 1) {
          throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能把菜单移动到已停用的父菜单下" });
        }
      }
      if (parent.parentId === id) {
        throw new BadRequestException({ code: ERROR_CODES.MENU_BAD_REQUEST, message: "不能将菜单移到自己的子孙菜单下" });
      }
      isFirst = false;
      currentId = parent.parentId;
    }
  }
}
