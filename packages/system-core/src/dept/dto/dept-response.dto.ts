/**
 * @file 部门响应 DTO
 *
 * 描述部门树以及创建/更新接口的响应结构。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 部门响应（树节点递归） */
export class DeptResponseDto {
  /** 部门 ID */
  @ApiProperty({ description: "部门 ID", example: "1" })
  deptId!: string;

  /** 父部门 ID */
  @ApiProperty({ description: "父部门 ID", example: "0" })
  parentId!: string;

  /** 祖级列表 */
  @ApiProperty({ description: "祖级列表", example: "0" })
  ancestors!: string;

  /** 部门名称 */
  @ApiProperty({ description: "部门名称", example: "研发部" })
  deptName!: string;

  /** 显示排序 */
  @ApiProperty({ description: "显示排序", example: 1 })
  orderNum!: number;

  /** 负责人名称 */
  @ApiPropertyOptional({
    description: "负责人名称",
    type: String,
    nullable: true,
  })
  leaderName?: string | null;

  /** 联系电话 */
  @ApiPropertyOptional({ description: "联系电话", type: String, nullable: true })
  phone?: string | null;

  /** 邮箱 */
  @ApiPropertyOptional({ description: "邮箱", type: String, nullable: true })
  email?: string | null;

  /** 状态（1 正常 0 停用） */
  @ApiProperty({
    description: "状态（1 正常 0 停用）",
    enum: [...STATUS_VALUES],
    example: 1,
  })
  status!: number;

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

  /** 子部门 */
  @ApiPropertyOptional({
    description: "子部门",
    type: () => [DeptResponseDto],
  })
  children?: DeptResponseDto[];
}

/** 部门选项（表单下拉，仅必要字段） */
export class DeptOptionDto {
  /** 部门 ID */
  @ApiProperty({ description: "部门 ID", example: "1" })
  deptId!: string;

  /** 部门名称 */
  @ApiProperty({ description: "部门名称", example: "研发部" })
  deptName!: string;

  /** 父部门 ID（0=顶级） */
  @ApiProperty({ description: "父部门 ID", example: "0" })
  parentId!: string;

  /** 子部门（listOptions 返回树形结构） */
  @ApiPropertyOptional({
    description: "子部门",
    type: () => [DeptOptionDto],
  })
  children?: DeptOptionDto[];
}

/** 删除部门响应（在部门详情基础上补充受影响的自定义数据权限角色） */
export class DeptRemoveResponseDto extends DeptResponseDto {
  /** 受影响的自定义数据权限角色数量 */
  @ApiProperty({
    description:
      "受影响的自定义数据权限角色数量（删除部门会同步移除这些角色的部门授权）",
    example: 0,
  })
  affectedRoleCount!: number;

  /** 受影响的角色名称（便于前端提示，已去重） */
  @ApiProperty({
    description: "受影响的角色名称（去重，供前端提示）",
    type: [String],
    example: [],
  })
  affectedRoleNames!: string[];
}
