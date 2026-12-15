/**
 * @file 角色响应 DTO
 *
 * 描述角色列表与创建/更新接口的响应结构。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationResponseDto } from "@uniplate/server-core";
import { DATA_SCOPE_VALUES, STATUS_VALUES } from "@uniplate/contracts";

/** 角色响应 */
export class RoleResponseDto {
  /** 角色 ID */
  @ApiProperty({ description: "角色 ID", example: "1" })
  roleId!: string;

  /** 角色名称 */
  @ApiProperty({ description: "角色名称", example: "管理员" })
  roleName!: string;

  /** 角色标识 */
  @ApiProperty({ description: "角色标识", example: "admin" })
  roleKey!: string;

  /** 显示排序 */
  @ApiProperty({ description: "显示排序", example: 1 })
  roleSort!: number;

  /** 数据权限范围（1-5） */
  @ApiProperty({
    description: "数据权限范围（1-5）",
    enum: [...DATA_SCOPE_VALUES],
    example: 1,
  })
  dataScope!: number;

  /** 状态（1 正常 0 停用） */
  @ApiProperty({
    description: "状态（1 正常 0 停用）",
    enum: [...STATUS_VALUES],
    example: 1,
  })
  status!: number;

  /** 是否系统内置角色 */
  @ApiProperty({ description: "是否系统内置角色", example: false })
  isSystem!: boolean;

  /** 备注 */
  @ApiPropertyOptional({ description: "备注", type: String, nullable: true })
  remark?: string | null;

  /** 创建人 ID */
  @ApiPropertyOptional({ description: "创建人 ID", type: String, nullable: true })
  creatorId?: string | null;

  /** 创建时间 */
  @ApiPropertyOptional({
    description: "创建时间",
    type: String,
    nullable: true,
  })
  createTime?: string | null;

  /** 更新人 ID */
  @ApiPropertyOptional({ description: "更新人 ID", type: String, nullable: true })
  updaterId?: string | null;

  /** 更新时间 */
  @ApiPropertyOptional({
    description: "更新时间",
    type: String,
    nullable: true,
  })
  updateTime?: string | null;

  /** 软删除时间 */
  @ApiPropertyOptional({
    description: "软删除时间",
    type: String,
    nullable: true,
  })
  deletedAt?: string | null;
}

/** 角色分页列表响应 */
export class RoleListResponseDto extends PaginationResponseDto {
  /** 角色列表 */
  @ApiProperty({ description: "角色列表", type: [RoleResponseDto] })
  rows!: RoleResponseDto[];
}

/** 角色选项（表单下拉，仅必要字段） */
export class RoleOptionDto {
  /** 角色 ID */
  @ApiProperty({ description: "角色 ID", example: "1" })
  roleId!: string;

  /** 角色名称 */
  @ApiProperty({ description: "角色名称", example: "管理员" })
  roleName!: string;

  /** 角色标识 */
  @ApiProperty({ description: "角色标识", example: "admin" })
  roleKey!: string;
}
