/**
 * @file 角色管理控制器
 *
 * 提供角色管理的 HTTP 接口：
 * - GET    /sys-roles      获取角色列表
 * - POST   /sys-roles      创建角色
 * - DELETE /sys-roles/:id  删除角色（逻辑删除）
 */

import {
  Controller,
  Get,
  Post,
  Put,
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
import { SysRoleService } from "@uniplate/system-core";
import {
  RoleListResponseDto,
  RoleOptionDto,
  RoleResponseDto,
} from "@uniplate/system-core";
import { CreateRoleDto } from "@uniplate/system-core";
import { UpdateRoleDto } from "@uniplate/system-core";
import { AssignMenusDto } from "@uniplate/system-core";
import { AssignDeptsDto } from "@uniplate/system-core";
import { ListRoleDto } from "@uniplate/system-core";
import {
  RequireAnyPermissions,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog, Idempotent } from "@uniplate/server-core";
import { SuccessResponseDto } from "@uniplate/server-core";

@ApiTags("角色管理")
@ApiBearerAuth()
@Controller("sys-roles")
export class SysRoleController {
  constructor(private readonly sysRoleService: SysRoleService) {}

  /** 获取表单选项用的启用角色列表 */
  @Get("options")
  @RequireAnyPermissions(
    "system:user:add",
    "system:user:edit",
    "system:role:add",
    "system:role:edit",
  )
  @ApiOperation({ summary: "获取角色选项" })
  @ApiOkResponse({ type: [RoleOptionDto] })
  async listOptions(@Req() req: AuthenticatedRequest) {
    return this.sysRoleService.listOptions(req.user!);
  }

  /** 获取角色列表 */
  @Get()
  @RequirePermissions("system:role:list")
  @ApiOperation({ summary: "获取角色列表" })
  @ApiOkResponse({ type: RoleListResponseDto })
  async list(@Query() query: ListRoleDto) {
    return this.sysRoleService.list(query);
  }

  /** 创建角色 */
  @Post()
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 1, module: "角色管理" })
  @RequirePermissions("system:role:add")
  @ApiOperation({ summary: "创建角色" })
  @ApiCreatedResponse({ type: RoleResponseDto })
  async create(@Body() dto: CreateRoleDto, @Req() req: AuthenticatedRequest) {
    return this.sysRoleService.create(dto, req.user!);
  }

  /** 更新角色 */
  @Patch(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "角色管理" })
  @RequirePermissions("system:role:edit")
  @ApiOperation({ summary: "更新角色" })
  @ApiOkResponse({ type: RoleResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async update(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: UpdateRoleDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.update(id, dto, req.user!);
  }

  /** 删除角色（逻辑删除） */
  @Delete(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "角色管理" })
  @RequirePermissions("system:role:remove")
  @ApiOperation({ summary: "删除角色" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async remove(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.remove(id, req.user!);
  }

  /** 获取角色关联的菜单ID列表 */
  @Get(":id/menus")
  @RequirePermissions("system:role:grant")
  @ApiOperation({ summary: "获取角色菜单" })
  @ApiOkResponse({ type: [String] })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async getRoleMenus(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.getRoleMenus(id, req.user!);
  }

  /** 获取角色自定义数据权限部门 */
  @Get(":id/depts")
  @RequirePermissions("system:role:grant")
  @ApiOperation({ summary: "获取角色部门数据权限" })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  @ApiOkResponse({ type: [String] })
  async getRoleDepts(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.getRoleDepts(id, req.user!);
  }

  /** 分配角色自定义数据权限部门 */
  @Put(":id/depts")
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "角色管理" })
  @RequirePermissions("system:role:grant")
  @ApiOperation({ summary: "分配角色部门数据权限" })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  @ApiOkResponse({ type: SuccessResponseDto })
  async assignDepts(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: AssignDeptsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.assignDepts(id, dto.deptIds, req.user!);
  }

  /** 分配角色菜单（全量替换） */
  @Put(":id/menus")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "角色管理" })
  @RequirePermissions("system:role:grant")
  @ApiOperation({ summary: "分配角色菜单" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async assignMenus(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: AssignMenusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysRoleService.assignMenus(id, dto.menuIds, req.user!);
  }
}
