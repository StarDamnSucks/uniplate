/**
 * @file 重置用户密码请求 DTO
 *
 * 独立于更新用户接口：重置他人密码需要单独的 system:user:reset 权限，
 * 避免仅有 system:user:edit 的角色接管账号。
 */

import {
  IsString,
  IsNotEmpty,
  MinLength,
  MaxLength,
  Matches,
  Validate,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import {
  IsNotCommonPasswordConstraint,
  MaxByteLength,
} from "@uniplate/server-core";

/** 重置用户密码请求数据传输对象 */
export class ResetUserPasswordDto {
  @ApiProperty({ description: "新密码" })
  @IsNotEmpty({ message: "密码不能为空" })
  @IsString()
  @MinLength(8, { message: "密码最少8位" })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message: "密码必须包含字母和数字",
  })
  @Validate(IsNotCommonPasswordConstraint)
  @MaxLength(128, { message: "密码不能超过128个字符" })
  @MaxByteLength(72, { message: "密码不能超过72字节" })
  password!: string;
}
