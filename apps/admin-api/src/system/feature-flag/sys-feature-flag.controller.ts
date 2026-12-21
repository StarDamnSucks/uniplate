/**
 * @file 功能开关控制器
 *
 * 提供运行时功能开关（feature flag）的 HTTP 接口：
 * - GET    /sys-feature-flags/evaluate  评估当前用户的全部功能开关（仅需登录）
 * - GET    /sys-feature-flags           获取开关列表（分页 + 标识模糊搜索）
 * - POST   /sys-feature-flags           创建开关
 * - PATCH  /sys-feature-flags/:id       更新开关（flagKey 创建后不可修改）
 * - DELETE /sys-feature-flags/:id       删除开关
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  ParseBigIntPipe,
  type AuthenticatedRequest,
} from "@uniplate/server-core";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import {
  CreateFeatureFlagDto,
  FeatureFlagListResponseDto,
  FeatureFlagResponseDto,
  ListFeatureFlagDto,
  SysFeatureFlagService,
  UpdateFeatureFlagDto,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog, SuccessResponseDto } from "@uniplate/server-core";

@ApiTags("功能开关")
@ApiBearerAuth()
@Controller("sys-feature-flags")
export class SysFeatureFlagController {
  constructor(
    private readonly sysFeatureFlagService: SysFeatureFlagService,
  ) {}

  /** 评估当前用户可见的功能开关（仅需登录，不要求管理权限） */
  @Get("evaluate")
  @ApiOperation({ summary: "评估当前用户的功能开关" })
  @ApiOkResponse({
    description: "以开关标识为键的布尔结果；未配置的开关按 false 处理",
    schema: {
      type: "object",
      additionalProperties: { type: "boolean" },
    },
  })
  async evaluate(@Req() req: AuthenticatedRequest) {
    return this.sysFeatureFlagService.evaluateForUser(req.user!);
  }

  /** 获取功能开关列表 */
  @Get()
  @RequirePermissions("system:flag:list")
  @ApiOperation({ summary: "获取功能开关列表" })
  @ApiOkResponse({ type: FeatureFlagListResponseDto })
  async list(@Query() query: ListFeatureFlagDto) {
    return this.sysFeatureFlagService.list(query);
  }

  /** 创建功能开关 */
  @Post()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 1, module: "功能开关" })
  @RequirePermissions("system:flag:add")
  @ApiOperation({ summary: "创建功能开关" })
  @ApiCreatedResponse({ type: FeatureFlagResponseDto })
  async create(@Body() dto: CreateFeatureFlagDto) {
    return this.sysFeatureFlagService.create(dto);
  }

  /** 更新功能开关 */
  @Patch(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "功能开关" })
  @RequirePermissions("system:flag:edit")
  @ApiOperation({ summary: "更新功能开关" })
  @ApiOkResponse({ type: FeatureFlagResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async update(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: UpdateFeatureFlagDto,
  ) {
    return this.sysFeatureFlagService.update(id, dto);
  }

  /** 删除功能开关（物理删除，配置表可重建） */
  @Delete(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "功能开关" })
  @RequirePermissions("system:flag:remove")
  @ApiOperation({ summary: "删除功能开关" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async remove(@Param("id", ParseBigIntPipe) id: bigint) {
    return this.sysFeatureFlagService.remove(id);
  }
}
