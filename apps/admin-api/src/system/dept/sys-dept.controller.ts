/**
 * @file 部门管理控制器
 *
 * 提供部门管理的 HTTP 接口：
 * - GET    /sys-depts      获取部门列表（返回树形结构）
 * - POST   /sys-depts      创建部门
 * - PATCH  /sys-depts/:id  更新部门
 * - DELETE /sys-depts/:id  删除部门（逻辑删除）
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
  getClientIp,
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
import { SysDeptService } from "@uniplate/system-core";
import {
  DeptOptionDto,
  DeptRemoveResponseDto,
  DeptResponseDto,
} from "@uniplate/system-core";
import { SensitiveFieldQueryDto } from "@uniplate/system-core";
import { SensitiveFieldsResponseDto } from "@uniplate/system-core";
import { CreateDeptDto } from "@uniplate/system-core";
import { UpdateDeptDto } from "@uniplate/system-core";
import {
  RequireAnyPermissions,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog, Idempotent } from "@uniplate/server-core";

@ApiTags("部门管理")
@ApiBearerAuth()
@Controller("sys-depts")
export class SysDeptController {
  constructor(private readonly sysDeptService: SysDeptService) {}

  /** 获取表单选项用的部门树（用户/角色表单可访问） */
  @Get("options")
  @RequireAnyPermissions(
    "system:dept:list",
    "system:user:add",
    "system:user:edit",
    "system:role:add",
    "system:role:edit",
  )
  @ApiOperation({ summary: "获取部门选项" })
  @ApiOkResponse({ type: [DeptOptionDto] })
  async listOptions(@Req() req: AuthenticatedRequest) {
    return this.sysDeptService.listOptions(req.user!);
  }

  /** 获取部门树形列表 */
  @Get()
  @RequirePermissions("system:dept:list")
  @ApiOperation({ summary: "获取部门列表" })
  @ApiOkResponse({ type: [DeptResponseDto] })
  async list(@Req() req: AuthenticatedRequest) {
    return this.sysDeptService.list(req.user!);
  }

  /**
   * 查看部门敏感字段
   *
   * 部门树只下发掩码值；本接口在数据权限范围内读取目标部门，
   * 由服务端写入审计后才返回完整负责人/电话/邮箱。
   */
  @Get(":id/sensitive")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @RequirePermissions("system:dept:list")
  @ApiOperation({ summary: "查看部门敏感字段" })
  @ApiOkResponse({ type: SensitiveFieldsResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async revealSensitive(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Query() query: SensitiveFieldQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysDeptService.revealSensitiveFields(
      id,
      query.field,
      req.user!,
      {
        method: req.method,
        url: req.originalUrl,
        ip: getClientIp(req),
      },
    );
  }

  /** 创建部门 */
  @Post()
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 1, module: "部门管理" })
  @RequirePermissions("system:dept:add")
  @ApiOperation({ summary: "创建部门" })
  @ApiCreatedResponse({ type: DeptResponseDto })
  async create(@Body() dto: CreateDeptDto, @Req() req: AuthenticatedRequest) {
    return this.sysDeptService.create(dto, req.user!);
  }

  /** 更新部门信息 */
  @Patch(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "部门管理" })
  @RequirePermissions("system:dept:edit")
  @ApiOperation({ summary: "更新部门" })
  @ApiOkResponse({ type: DeptResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async update(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: UpdateDeptDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysDeptService.update(id, dto, req.user!);
  }

  /** 删除部门（逻辑删除） */
  @Delete(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "部门管理" })
  @RequirePermissions("system:dept:remove")
  @ApiOperation({ summary: "删除部门" })
  @ApiOkResponse({ type: DeptRemoveResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async remove(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysDeptService.remove(id, req.user!);
  }
}
