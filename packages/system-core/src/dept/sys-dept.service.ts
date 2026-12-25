/**
 * @file 部门管理服务
 *
 * 提供部门 CRUD 业务逻辑，支持树形结构构建。
 * 部门以扁平列表存储，通过 parentId 字段关联父子关系。
 */

import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { mapDefined } from "@uniplate/server-core";
import { handlePrismaError } from "@uniplate/server-core";
import { findOrThrow } from "@uniplate/server-core";
import { softRemove } from "@uniplate/server-core";
import { CacheHelper } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { RbacCacheService } from "../rbac/rbac-cache.service";
import { SysRoleService } from "../role/sys-role.service";
import { REDIS_KEYS, CACHE_TTL } from "@uniplate/server-core";
import type { DtoConforms, Expect } from "@uniplate/server-core";
import { CreateDeptDto } from "./dto/create-dept.dto";
import { UpdateDeptDto } from "./dto/update-dept.dto";
import type {
  DeptOptionDto,
  DeptRemoveResponseDto,
  DeptResponseDto,
} from "./dto/dept-response.dto";
import {
  updateChildAncestors,
  calculateNewAncestors,
  lockDeptTree,
  normalizeAncestors,
} from "./dept-utils";
import {
  areDeptsInDataScopeInTx,
  isDeptInDataScope,
  resolveVisibleDeptIds,
} from "../rbac/data-scope-resolver";
import {
  DEPT_OPTION_SELECT,
  DEPT_SELECT,
  DEPT_SENSITIVE_FIELDS,
  maskDeptPii,
  maskDeptTree,
  toDeptOptionTree,
  toDeptTree,
  type DeptOptionTreeNode,
  type DeptResponseNode,
  type DeptTreeNode,
} from "./dept-read-model";
import {
  SensitiveAccessAuditService,
  type SensitiveAccessRequestInfo,
} from "../log/sensitive-access-audit.service";
import {
  pickSensitiveFields,
  resolveSensitiveFields,
} from "../log/sensitive-fields";
import type { SensitiveFieldsResponseDto } from "../log/dto/sensitive-access.dto";
import type { CurrentUser } from "@uniplate/server-core";

@Injectable()
export class SysDeptService {
  private readonly logger = new Logger(SysDeptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
    private readonly rbacCache: RbacCacheService,
    private readonly roleService: SysRoleService,
    private readonly sensitiveAudit: SensitiveAccessAuditService,
  ) {}

  /**
   * 仅保留可见部门及其祖先节点，保证前端树结构完整
   *
   * 祖先节点只用于维持层级，不下发负责人手机/邮箱等 PII：否则 scope=3/4/5
   * 的用户可以通过部门管理页拿到从根到本部门的整条组织链联系方式。
   */
  private filterTreeByVisibleIds(
    tree: DeptTreeNode[],
    visibleIds: bigint[],
  ): DeptResponseNode[] {
    const allowed = new Set(visibleIds.map((id) => String(id)));
    const filter = (nodes: DeptTreeNode[]): DeptResponseNode[] =>
      nodes.flatMap((node) => {
        const children = filter(node.children);
        const visible = allowed.has(node.deptId);
        if (!visible && children.length === 0) return [];
        const copy: DeptResponseNode = { ...node, children };
        if (!visible) {
          delete copy.leaderName;
          delete copy.phone;
          delete copy.email;
        }
        return [copy];
      });
    return filter(tree);
  }

  /** 非超管操作部门前校验其是否位于自身数据权限范围内 */
  private async assertDeptInScope(
    deptId: bigint,
    currentUser: CurrentUser,
    action: "创建" | "更新" | "删除",
  ): Promise<void> {
    if (currentUser.isAdmin) return;
    const allowed = await isDeptInDataScope(
      deptId,
      currentUser,
      this.cache,
      this.prisma,
    );
    if (!allowed) {
      throw new ForbiddenException({ code: ERROR_CODES.DEPT_FORBIDDEN, message: `无权${action}数据权限范围外的部门` });
    }
  }

  /**
   * 部门树锁之后基于事务客户端复查数据权限范围
   *
   * 事务外预检走缓存；若另一管理员在这期间把目标部门或新父部门移出
   * 操作者范围，全局权限缓存版本要到对方提交后才递增，等锁者可能仍读到
   * 旧缓存。这里按事务内角色关联与当前 ancestors 重算，失败沿用原
   * ForbiddenException，防止跨出数据范围写部门树。
   *
   * @param tx - Prisma 事务客户端（已持有部门树 advisory lock）
   * @param deptIds - 需要仍在操作者范围内的部门 ID
   * @param currentUser - 当前登录用户
   * @param action - 操作名称（用于错误消息）
   */
  private async assertDeptsInScopeInTx(
    tx: Prisma.TransactionClient,
    deptIds: bigint[],
    currentUser: CurrentUser,
    action: "创建" | "更新" | "删除",
  ): Promise<void> {
    if (currentUser.isAdmin) return;
    const allowed = await areDeptsInDataScopeInTx(deptIds, currentUser, tx);
    if (allowed.every(Boolean)) return;
    throw new ForbiddenException({ code: ERROR_CODES.DEPT_FORBIDDEN, message: `无权${action}数据权限范围外的部门` });
  }

  /**
   * 获取表单选项用的轻量部门树
   *
   * 仅返回 ID、名称与父级，供用户/角色表单下拉使用；不复用完整列表缓存。
   *
   * @param currentUser - 当前登录用户（用于可见范围过滤，必填）
   */
  async listOptions(currentUser: CurrentUser): Promise<DeptOptionTreeNode[]> {
    const depts = await this.prisma.sysDept.findMany({
      // 停用部门不可再被选择，避免用户挂到不可用部门
      where: { status: 1 },
      select: DEPT_OPTION_SELECT,
      orderBy: [{ orderNum: "asc" }, { deptId: "asc" }],
    });

    // L24: 必填参数，避免调用方漏传时静默退化为「全量部门」
    if (!currentUser.isAdmin) {
      const visibleIds = await resolveVisibleDeptIds(
        currentUser,
        this.cache,
        this.prisma,
      );
      if (visibleIds) {
        const byId = new Map(depts.map((dept) => [String(dept.deptId), dept]));
        const included = new Set<string>();

        // 仅返回可见部门及其祖先，保证树结构完整
        for (const id of visibleIds) {
          let current = byId.get(String(id));
          while (current) {
            const currentId = String(current.deptId);
            if (included.has(currentId)) break;
            included.add(currentId);
            if (current.parentId === BigInt(0)) break;
            current = byId.get(String(current.parentId));
          }
        }

        return toDeptOptionTree(
          depts.filter((dept) => included.has(String(dept.deptId))),
        );
      }
    }

    return toDeptOptionTree(depts);
  }

  /**
   * 获取部门树形列表
   *
   * 查询所有未删除的部门，按排序号升序排列，然后递归构建为树形结构。
   * 非超管只能看到自身数据权限范围内的部门及其祖先，避免通过部门管理页
   * 获取完整组织架构与负责人联系方式。
   *
   * @param currentUser - 当前登录用户（用于可见范围过滤，必填）
   * @returns 嵌套的部门树数组
   */
  async list(currentUser: CurrentUser): Promise<DeptResponseNode[]> {
    const tree = await this.cache.getOrSetVersioned<DeptTreeNode[]>(
      REDIS_KEYS.CACHE_DEPTS_TREE,
      REDIS_KEYS.CACHE_DEPTS_VERSION,
      async () => {
        // 软删除中间件自动过滤已删除记录
        const depts = await this.prisma.sysDept.findMany({
          select: DEPT_SELECT,
          orderBy: [{ orderNum: "asc" }, { deptId: "asc" }],
        });
        return toDeptTree(depts);
      },
      CACHE_TTL.DEPTS_TREE,
    );

    // 缓存里保存完整值（编辑回填需要），响应统一掩码；
    // 祖先节点在 filterTreeByVisibleIds 中仍会整体移除 PII。
    const maskedTree = maskDeptTree(tree);
    if (currentUser.isAdmin) return maskedTree;

    const visibleIds = await resolveVisibleDeptIds(
      currentUser,
      this.cache,
      this.prisma,
    );
    // null 表示不限制（如 scope=1）；空数组表示无可见部门
    if (visibleIds === null) return maskedTree;
    return this.filterTreeByVisibleIds(maskedTree, visibleIds);
  }

  /**
   * 创建部门
   *
   * 非超管只能在自身数据权限范围内创建子部门，且不能新建顶级部门。
   *
   * @param data - 部门数据
   * @param currentUser - 当前登录用户
   * @returns 创建的部门对象
   */
  async create(data: CreateDeptDto, currentUser: CurrentUser) {
    const parentId = data.parentId ? BigInt(data.parentId) : BigInt(0);
    if (!currentUser.isAdmin) {
      if (parentId === BigInt(0)) {
        throw new ForbiddenException({ code: ERROR_CODES.DEPT_FORBIDDEN, message: "仅超级管理员可创建顶级部门" });
      }
      await this.assertDeptInScope(parentId, currentUser, "创建");
    }

    // H1: 先写库，成功后再删缓存，避免 TOCTOU 竞态
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // 锁住整棵树，保证重复校验、父读取与 ancestors 计算使用同一快照
        await lockDeptTree(tx);
        await this.assertDeptsInScopeInTx(tx, [parentId], currentUser, "创建");

        // 校验同级部门名称唯一性
        const existing = await tx.sysDept.findFirst({
          where: {
            parentId: BigInt(data.parentId || 0),
            deptName: data.deptName,
          },
        });
        if (existing) {
          throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "同级部门名称已存在" });
        }

        // 构建 ancestors 祖级列表：查询父部门的 ancestors 并追加父部门ID
        let ancestors = "0";
        if (data.parentId && data.parentId !== "0") {
          const parentDept = await tx.sysDept.findUnique({
            where: { deptId: BigInt(data.parentId) },
            select: { ancestors: true, status: true },
          });
          if (!parentDept) {
            throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "父部门不存在" });
          }
          if (parentDept.status !== 1) {
            throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "父部门已停用" });
          }
          ancestors = `${normalizeAncestors(parentDept.ancestors)},${String(BigInt(data.parentId))}`;
        }

        // L8: 数据库唯一索引兜底，并发创建同名部门时由 DB 拒绝
        return tx.sysDept.create({
          data: {
            deptName: data.deptName, // 部门名称
            parentId: BigInt(data.parentId || 0), // 父部门ID（0=顶级）
            ancestors, // 祖级列表（用于快速查询上级部门）
            orderNum: data.orderNum ?? 0, // 显示排序
            ...(data.leader !== undefined ? { leaderName: data.leader } : {}), // 负责人
            ...(data.phone !== undefined ? { phone: data.phone } : {}), // 联系电话
            ...(data.email !== undefined ? { email: data.email } : {}), // 邮箱
            status: data.status ?? 1, // 状态（1=正常）
          },
        });
      });

      await this.rbacCache.invalidateFor({
        entity: "dept",
        fields: ["tree"],
      });
      return maskDeptPii(result);
    } catch (e: unknown) {
      // 使用统一的 Prisma 错误处理工具替代手动 P2002 检查
      handlePrismaError(e, { uniqueMessage: "同级部门名称已存在" });
    }
  }

  /**
   * 更新部门信息
   *
   * 当 parentId 变更时，自动重新计算 ancestors 并递归更新所有子部门。
   * 非超管只能更新自身数据权限范围内的部门，也不能把部门移出该范围。
   *
   * @param id - 部门ID
   * @param data - 更新数据
   * @param currentUser - 当前登录用户
   */
  async update(id: bigint, data: UpdateDeptDto, currentUser: CurrentUser) {
    const existingDept = await findOrThrow(
      (args: Prisma.SysDeptFindUniqueArgs) =>
        this.prisma.sysDept.findUnique(args),
      { deptId: id },
      "部门",
    );

    await this.assertDeptInScope(id, currentUser, "更新");

    if (data.parentId !== undefined) {
      if (data.parentId === null) {
        throw new BadRequestException({ code: ERROR_CODES.DEPT_BAD_REQUEST, message: "父部门ID不能为 null" });
      }
      const newParentId = BigInt(data.parentId);
      if (!currentUser.isAdmin) {
        if (newParentId === BigInt(0)) {
          throw new ForbiddenException({ code: ERROR_CODES.DEPT_FORBIDDEN, message: "仅超级管理员可将部门移动到顶级" });
        }
        await this.assertDeptInScope(newParentId, currentUser, "更新");
      }
    }

    // 同级部门名称唯一性预检（仅未删除记录，数据库部分唯一索引兜底并发）
    if (data.deptName !== undefined || data.parentId !== undefined) {
      const effectiveParentId =
        data.parentId !== undefined
          ? BigInt(data.parentId)
          : existingDept.parentId;
      const effectiveName = data.deptName ?? existingDept.deptName;
      const duplicate = await this.prisma.sysDept.findFirst({
        where: { parentId: effectiveParentId, deptName: effectiveName },
        select: { deptId: true },
      });
      if (duplicate && duplicate.deptId !== id) {
        throw new ConflictException({ code: ERROR_CODES.DEPT_CONFLICT, message: "同级部门名称已存在" });
      }
    }

    // 显式提取允许更新的字段，防止批量赋值攻击
    const updateData = mapDefined(data, {
      deptName: "deptName",
      orderNum: "orderNum",
      leader: "leaderName",
      phone: "phone",
      email: "email",
      status: "status",
    }) as Prisma.SysDeptUpdateInput;

    const parentIdStr = data.parentId;
    const newParentId =
      parentIdStr !== undefined ? BigInt(parentIdStr) : undefined;
    if (newParentId !== undefined) {
      updateData.parentId = newParentId;
    }

    // 统一走一条事务路径：锁、检查、自身更新与子部门更新必须原子完成。
    const { result: updated, structureChanged } = await this.prisma
      .$transaction(async (tx) => {
        await lockDeptTree(tx);

        // 行锁与树 advisory lock 一起使用：并发创建子部门/分配用户
        // 会在触发器/外键检查处等待，计数不会在更新前过期。
        // 必须在拿锁后重读最新 status：停用守卫与缓存失效范围都要按
        // 事务内状态判定，不能用事务外预读值（并发启用后可绕过守卫）。
        const lockedRows = await tx.$queryRaw<Array<{ status: number }>>`
          SELECT status FROM sys_dept WHERE dept_id = ${id} FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException({ code: ERROR_CODES.DEPT_NOT_FOUND, message: "部门不存在" });
        }
        // 目标部门与新父部门都必须在操作者最新数据范围内
        await this.assertDeptsInScopeInTx(
          tx,
          newParentId !== undefined ? [id, newParentId] : [id],
          currentUser,
          "更新",
        );
        const disabling = data.status === 0 && locked.status !== 0;

        if (disabling) {
          const childCount = await tx.sysDept.count({
            where: { parentId: id },
          });
          if (childCount > 0) {
            throw new ConflictException({ code: ERROR_CODES.DEPT_CONFLICT, message: `有 ${childCount} 个子部门，不能停用该部门` });
          }
          const userCount = await tx.sysUser.count({
            where: { deptId: id },
          });
          if (userCount > 0) {
            throw new ConflictException({ code: ERROR_CODES.DEPT_CONFLICT, message: `有 ${userCount} 个用户绑定此部门，不能停用该部门` });
          }
        }

        let ancestors: string | undefined;
        if (newParentId !== undefined && parentIdStr !== undefined) {
          // 计算新的 ancestors（含循环引用检测）
          ancestors = await calculateNewAncestors(
            tx,
            id,
            newParentId,
            parentIdStr,
          );
          updateData.ancestors = ancestors;
        }

        const result = await tx.sysDept.update({
          where: { deptId: id },
          data: updateData,
        });
        if (ancestors !== undefined) {
          await updateChildAncestors(tx, id, ancestors);
        }

        // 结构变更（移动部门）或停用会影响其他人的数据范围，需要全局失效权限缓存；
        // 纯字段变更（改名/排序/负责人/联系方式/启用）只失效部门名称缓存，
        // 否则改一次电话就会让全站用户的权限缓存同时失效，形成惊群。
        return {
          result,
          structureChanged: newParentId !== undefined || disabling,
        };
      })
      .catch((e: unknown) =>
        handlePrismaError(e, { uniqueMessage: "同级部门名称已存在" }),
      );

    // H1: 先写库，成功后再清除缓存，避免 TOCTOU 竞态
    await this.rbacCache.invalidateFor({
      entity: "dept",
      id,
      fields: structureChanged ? ["structure"] : ["name"],
    });

    return maskDeptPii(updated);
  }

  /** 删除部门（逻辑删除） */
  async remove(id: bigint, currentUser: CurrentUser) {
    await findOrThrow(
      (args: Prisma.SysDeptFindUniqueArgs) =>
        this.prisma.sysDept.findUnique(args),
      { deptId: id },
      "部门",
    );
    await this.assertDeptInScope(id, currentUser, "删除");

    // 子部门/用户绑定/角色关联必须在同一事务内、拿到部门行锁之后复查：
    // 事务外的 count 与软删之间的并发窗口会允许用户被挂到已删除部门上
    // （软删除不触发 ON DELETE SET NULL）。
    // 必须先取 advisory lock 再取行锁：create/update 都是 advisory → row，
    // 这里若 row → advisory 会与并发的部门编辑形成死锁。
    const { result, affectedRoleNames } = await this.prisma
      .$transaction(async (tx) => {
        await lockDeptTree(tx);

        const locked = await tx.$queryRaw<Array<{ dept_id: bigint }>>`
          SELECT dept_id
          FROM sys_dept
          WHERE dept_id = ${id} AND deleted_at IS NULL
          FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new NotFoundException({ code: ERROR_CODES.DEPT_NOT_FOUND, message: "部门不存在" });
        }
        await this.assertDeptsInScopeInTx(tx, [id], currentUser, "删除");

        // 检查是否有子部门
        const childDeptCount = await tx.sysDept.count({
          where: { parentId: id },
        });
        if (childDeptCount > 0) {
          throw new ConflictException({ code: ERROR_CODES.DEPT_CONFLICT, message: `有 ${childDeptCount} 个子部门，请先删除子部门` });
        }

        // 检查是否有用户绑定此部门
        const userCount = await tx.sysUser.count({
          where: { deptId: id },
        });
        if (userCount > 0) {
          throw new ConflictException({ code: ERROR_CODES.DEPT_CONFLICT, message: `有 ${userCount} 个用户绑定此部门，无法删除` });
        }

        // L23: 删除部门会同步移除其他角色的自定义数据权限（缩小其数据范围），
        // 先由 role 域统计受影响角色并在响应中返回，避免管理员在无感知的情况下改掉别人权限。
        // sysRoleDept 的写入只允许发生在 role 域。
        const names = await this.roleService.removeDeptGrants(tx, id);

        const removed = await softRemove(
          (args: Prisma.SysDeptUpdateArgs) => tx.sysDept.update(args),
          { deptId: id },
          "部门",
        );

        return { result: removed, affectedRoleNames: names };
      })
      .catch((e: unknown) =>
        handlePrismaError(e, { notFoundMessage: "部门不存在" }),
      );

    // 缓存清除在 DB 写入成功之后执行
    await this.rbacCache.invalidateFor({
      entity: "dept",
      id,
      fields: ["structure"],
    });

    if (affectedRoleNames.length > 0) {
      this.logger.warn(
        `删除部门 ${id} 同时移除了 ${affectedRoleNames.length} 个角色的自定义数据权限: ${affectedRoleNames.join(", ")}`,
      );
    }

    return {
      ...maskDeptPii(result),
      affectedRoleCount: affectedRoleNames.length,
      affectedRoleNames,
    };
  }

  /**
   * 查看部门敏感字段
   *
   * 目标部门必须在当前用户的数据权限范围内（范围外按不存在处理），
   * 读取成功后由服务端写审计，审计失败则不返回明文。
   *
   * @param id - 部门 ID
   * @param field - 只查看单个字段；省略时返回全部可查看字段
   * @param currentUser - 当前登录用户
   * @param requestInfo - HTTP 请求上下文（写入审计）
   * @returns 字段名 → 明文值
   */
  async revealSensitiveFields(
    id: bigint,
    field: string | undefined,
    currentUser: CurrentUser,
    requestInfo: SensitiveAccessRequestInfo,
  ): Promise<SensitiveFieldsResponseDto> {
    const dept = await this.prisma.sysDept.findUnique({
      where: { deptId: id },
      select: { phone: true, email: true },
    });
    const inScope = await isDeptInDataScope(
      id,
      currentUser,
      this.cache,
      this.prisma,
    );
    if (!dept || !inScope) {
      throw new NotFoundException({
        code: ERROR_CODES.DEPT_NOT_FOUND,
        message: "部门不存在",
      });
    }

    const fields = resolveSensitiveFields(
      field,
      DEPT_SENSITIVE_FIELDS,
      ERROR_CODES.DEPT_BAD_REQUEST,
    );
    await this.sensitiveAudit.record(
      { scene: "dept-list", targetId: String(id), fields },
      currentUser,
      requestInfo,
    );
    return { fields: pickSensitiveFields(dept, fields) };
  }
}

/** 编译期断言：部门树/选项树与增删改的实际返回类型必须与响应 DTO 一致 */
type _DeptListReturnMatchesDto = Expect<
  DtoConforms<Awaited<ReturnType<SysDeptService["list"]>>[number], DeptResponseDto>
>;
type _DeptOptionListReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysDeptService["listOptions"]>>[number],
    DeptOptionDto
  >
>;
type _DeptCreateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysDeptService["create"]>>,
    Omit<DeptResponseDto, "children">
  >
>;
type _DeptUpdateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysDeptService["update"]>>,
    Omit<DeptResponseDto, "children">
  >
>;
type _DeptRemoveReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysDeptService["remove"]>>,
    Omit<DeptRemoveResponseDto, "children">
  >
>;
