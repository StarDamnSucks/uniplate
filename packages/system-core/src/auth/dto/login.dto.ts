/**
 * @file 登录请求 DTO
 *
 * 定义登录接口的请求参数结构，使用 class-validator 进行参数校验
 */

import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { MaxByteLength, Trim } from '@uniplate/server-core';
import { ApiProperty } from '@nestjs/swagger';

/** 登录请求数据传输对象 */
export class LoginDto {
  @ApiProperty({ description: '用户名' })
  // 从密码管理器/聊天窗口粘贴的用户名常带首尾空格；
  // citext 只忽略大小写，trim 必须在查询前完成。
  @Trim()
  @IsNotEmpty({ message: '用户名不能为空' })
  @IsString()
  @MaxLength(64, { message: '用户名不能超过64个字符' })
  username!: string;

  @ApiProperty({ description: '密码' })
  @IsNotEmpty({ message: '密码不能为空' })
  @IsString()
  // 登录不套用密码策略：bcrypt 哈希无法反查历史口令长度，
  // 强制 8 位下限会锁死 6-7 位的老账号；强度校验只在设置/重置密码时执行。
  @MaxLength(128, { message: '密码不能超过128个字符' })
  @MaxByteLength(72, { message: '密码不能超过72字节' })
  password!: string;
}
