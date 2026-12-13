/**
 * @file 认证响应 DTO
 *
 * 描述登录、刷新、当前用户信息和登出接口的响应结构。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 登录/刷新响应 */
export class LoginResponseDto {
  /** Access Token */
  @ApiProperty({ description: "访问令牌" })
  accessToken!: string;

  /** CSRF Token */
  @ApiPropertyOptional({ description: "CSRF 令牌" })
  csrfToken?: string;

  /** 是否需要立即修改密码 */
  @ApiPropertyOptional({ description: "是否需要立即修改密码" })
  mustChangePassword?: boolean;
}

/** 当前用户信息响应 */
export class CurrentUserResponseDto {
  /** 用户 ID */
  @ApiProperty({ description: "用户 ID", example: "1" })
  id!: string;

  /** 用户名 */
  @ApiProperty({ description: "用户名" })
  username!: string;

  /** 昵称 */
  @ApiProperty({ description: "昵称" })
  nickname!: string;

  /** 是否超级管理员 */
  @ApiPropertyOptional({ description: "是否超级管理员", example: false })
  isAdmin?: boolean;

  /** 邮箱 */
  @ApiPropertyOptional({ description: "邮箱" })
  email?: string;

  /** 头像 */
  @ApiPropertyOptional({ description: "头像地址" })
  avatar?: string;

  /** 角色标识列表 */
  @ApiProperty({ description: "角色标识列表", type: [String] })
  roles!: string[];

  /** 角色名称列表 */
  @ApiPropertyOptional({ description: "角色名称列表", type: [String] })
  roleNames?: string[];

  /** 权限标识列表 */
  @ApiProperty({ description: "权限标识列表", type: [String] })
  permissions!: string[];

  /** 是否需要强制修改密码 */
  @ApiPropertyOptional({ description: "是否需要强制修改密码" })
  mustChangePassword?: boolean;
}
