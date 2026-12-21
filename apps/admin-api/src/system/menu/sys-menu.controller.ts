/**
 * @file 菜单管理控制器
 *
 * 提供菜单管理的 HTTP 接口：
 * - GET    /sys-menus/tree   获取菜单树结构
 * - POST   /sys-menus        创建菜单
 * - PATCH  /sys-menus/:id    更新菜单
 * - DELETE /sys-menus/:id    删除菜单（逻辑删除）
 */

import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
} from "@nestjs/common";
import {
  ParseBigIntPipe,
  type AuthenticatedRequest,
} from "@uniplate/server-core";
import {
  ApiTags,
  ApiParam,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { SysMenuService } from "@uniplate/system-core";
import { MenuResponseDto } from "@uniplate/system-core";
import { MenuTreeQueryDto } from "@uniplate/system-core";
import { CreateMenuDto } from "@uniplate/system-core";
import { UpdateMenuDto } from "@uniplate/system-core";
import {
  RequireAnyPermissions,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog, Idempotent } from "@uniplate/server-core";

@ApiTags("菜单管理")
@ApiBearerAuth()
@Controller("sys-menus")
export class SysMenuController {
  constructor(private readonly sysMenuService: SysMenuService) {}

  /**
   * 获取管理用全量菜单树
   *
   * 返回包含已停用菜单和按钮类型在内的完整菜单树，
   * 用于菜单管理页以及角色授权弹窗。必须持有菜单查看或角色授权权限，
   * 仅持有 `system:role:list` 不能读取全量权限码。
   */
  @Get()
  @RequireAnyPermissions("system:menu:list", "system:role:grant")
  @ApiOperation({ summary: "查询全部菜单（管理用，含按钮与停用项）" })
  @ApiOkResponse({ type: [MenuResponseDto] })
  async listAll(): Promise<MenuResponseDto[]> {
    return this.sysMenuService.listAll();
  }

  /**
   * 获取菜单树
   *
   * 返回当前用户有权访问的嵌套菜单结构，用于前端渲染侧边栏。
   * 仅要求登录，不要求菜单管理权限；非管理员按角色菜单过滤。
   */
  @Get("tree")
  @ApiOperation({ summary: "获取当前用户可见的菜单树" })
  @ApiOkResponse({ type: [MenuResponseDto] })
  async tree(
    @Req() req: AuthenticatedRequest,
    @Query() query?: MenuTreeQueryDto,
  ): Promise<MenuResponseDto[]> {
    return this.sysMenuService.tree(query, req.user!);
  }

  /** 创建菜单 */
  @Post()
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 1, module: "菜单管理" })
  @RequirePermissions("system:menu:add")
  @ApiOperation({ summary: "创建菜单" })
  @ApiCreatedResponse({ type: MenuResponseDto })
  async create(@Body() dto: CreateMenuDto, @Req() req: AuthenticatedRequest) {
    return this.sysMenuService.create(dto, req.user!);
  }

  /** 更新菜单 */
  @Patch(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "菜单管理" })
  @RequirePermissions("system:menu:edit")
  @ApiOperation({ summary: "更新菜单" })
  @ApiOkResponse({ type: MenuResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async update(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: UpdateMenuDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysMenuService.update(id, dto, req.user!);
  }

  /** 删除菜单（逻辑删除） */
  @Delete(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "菜单管理" })
  @RequirePermissions("system:menu:remove")
  @ApiOperation({ summary: "删除菜单" })
  @ApiOkResponse({ type: MenuResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async remove(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysMenuService.remove(id, req.user!);
  }
}
