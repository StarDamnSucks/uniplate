/**
 * @file 菜单响应 DTO
 *
 * 描述菜单树以及创建/更新接口的响应结构。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { MENU_TYPE_VALUES, STATUS_VALUES } from "@uniplate/contracts";

/** 菜单响应（树节点递归） */
export class MenuResponseDto {
  /** 菜单 ID */
  @ApiProperty({ description: "菜单 ID", example: "1" })
  menuId!: string;

  /** 菜单名称 */
  @ApiProperty({ description: "菜单名称", example: "系统管理" })
  menuName!: string;

  /** 菜单类型（0 目录 1 菜单 2 按钮） */
  @ApiProperty({
    description: "菜单类型（0 目录 1 菜单 2 按钮）",
    enum: [...MENU_TYPE_VALUES],
    example: 0,
  })
  menuType!: number;

  /** 显示排序 */
  @ApiProperty({ description: "显示排序", example: 1 })
  orderNum!: number;

  /** 路由名称 */
  @ApiPropertyOptional({ description: "路由名称", type: String, nullable: true })
  routerName?: string | null;

  /** 父菜单 ID */
  @ApiProperty({ description: "父菜单 ID", example: "0" })
  parentId!: string;

  /** 路由路径 */
  @ApiPropertyOptional({ description: "路由路径", type: String, nullable: true })
  path?: string | null;

  /** 权限标识 */
  @ApiPropertyOptional({ description: "权限标识", type: String, nullable: true })
  permission?: string | null;

  /** 元信息（JSON 字符串） */
  @ApiProperty({ description: "元信息（JSON 字符串）", example: "{}" })
  metaInfo!: string;

  /** 状态（1 启用 0 停用） */
  @ApiProperty({
    description: "状态（1 启用 0 停用）",
    enum: [...STATUS_VALUES],
    example: 1,
  })
  status!: number;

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

  /** 子菜单 */
  @ApiPropertyOptional({
    description: "子菜单",
    type: () => [MenuResponseDto],
  })
  children?: MenuResponseDto[];
}
