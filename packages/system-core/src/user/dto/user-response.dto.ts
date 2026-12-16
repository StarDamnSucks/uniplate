/**
 * @file 用户响应 DTO
 *
 * 描述用户列表、详情以及创建/更新接口的响应结构。
 *
 * 字段可空性以数据库与 Prisma select 的真实返回为准：
 * 恒存在的列一律声明为必填（`!: T`），只有值本身可为 null 时才使用 `T | null`。
 * `sys-user.service.ts` 用 `DtoConforms` 在编译期校验本文件与 Prisma 行一致。
 */

import { ApiProperty } from "@nestjs/swagger";
import { STATUS_VALUES } from "@uniplate/contracts";
import { PaginationResponseDto } from "@uniplate/server-core";

/** 用户关联角色简要信息 */
export class UserRoleBriefResponseDto {
  /** 角色 ID（BigInt 序列化为字符串） */
  @ApiProperty({ description: "角色 ID", example: "1" })
  roleId!: string;

  /** 角色名称 */
  @ApiProperty({ description: "角色名称", example: "管理员" })
  roleName!: string;
}

/** 用户关联部门简要信息 */
export class UserDeptBriefResponseDto {
  /** 部门名称 */
  @ApiProperty({ description: "部门名称", example: "研发部" })
  deptName!: string;
}

/** 用户基础响应（列表与详情共有的字段，不含部门关系） */
export class UserBaseResponseDto {
  /** 用户 ID */
  @ApiProperty({ description: "用户 ID", example: "1" })
  userId!: string;

  /** 用户名 */
  @ApiProperty({ description: "用户名" })
  username!: string;

  /** 昵称 */
  @ApiProperty({ description: "昵称" })
  nickname!: string;

  /** 邮箱 */
  @ApiProperty({ description: "邮箱", type: String, nullable: true })
  email!: string | null;

  /** 手机号 */
  @ApiProperty({ description: "手机号", type: String, nullable: true })
  phoneNumber!: string | null;

  /** 头像 */
  @ApiProperty({ description: "头像地址", type: String, nullable: true })
  avatar!: string | null;

  /** 状态（1 正常 0 停用） */
  @ApiProperty({
    description: "状态（1 正常 0 停用）",
    enum: [...STATUS_VALUES],
    example: 1,
  })
  status!: number;

  /** 是否超级管理员 */
  @ApiProperty({ description: "是否超级管理员", example: false })
  isAdmin!: boolean;

  /** 部门 ID */
  @ApiProperty({ description: "部门 ID", type: String, nullable: true })
  deptId!: string | null;

  /** 最后登录 IP */
  @ApiProperty({ description: "最后登录 IP", type: String, nullable: true })
  loginIp!: string | null;

  /** 最后登录时间 */
  @ApiProperty({ description: "最后登录时间", type: String, nullable: true })
  loginDate!: string | null;

  /** 创建时间（数据库非空列，响应中必定存在） */
  @ApiProperty({ description: "创建时间", type: String })
  createTime!: string;

  /** 更新时间（数据库非空列，响应中必定存在） */
  @ApiProperty({ description: "更新时间", type: String })
  updateTime!: string;
}

/** 用户详情响应（创建/更新接口） */
export class UserDetailResponseDto extends UserBaseResponseDto {
  /** 部门信息 */
  @ApiProperty({
    description: "部门信息",
    type: UserDeptBriefResponseDto,
    nullable: true,
  })
  dept!: UserDeptBriefResponseDto | null;
}

/** 用户列表项响应 */
export class UserListItemResponseDto extends UserBaseResponseDto {
  /** 部门名称（列表接口已扁平化，不再返回 dept 对象） */
  @ApiProperty({ description: "部门名称", type: String, nullable: true })
  deptName!: string | null;

  /** 角色 ID 列表 */
  @ApiProperty({ description: "角色 ID 列表", type: [String] })
  roleIds!: string[];

  /** 角色列表 */
  @ApiProperty({
    description: "角色列表",
    type: [UserRoleBriefResponseDto],
  })
  roles!: UserRoleBriefResponseDto[];
}

/** 用户分页列表响应 */
export class UserListResponseDto extends PaginationResponseDto {
  /** 用户列表 */
  @ApiProperty({
    description: "用户列表",
    type: [UserListItemResponseDto],
  })
  rows!: UserListItemResponseDto[];
}
