/**
 * @file 注销账号请求 DTO
 */

import { ApiProperty } from "@nestjs/swagger";
import { IsString, MaxLength, MinLength } from "class-validator";
import { MaxByteLength } from "@uniplate/server-core";

/** 注销当前账号：要求再次输入密码，避免会话被劫持后一键销号 */
export class DeleteAccountDto {
  @ApiProperty({ description: "当前登录密码" })
  @IsString()
  @MinLength(1, { message: "请输入密码" })
  @MaxLength(128, { message: "密码不能超过128个字符" })
  @MaxByteLength(72, { message: "密码不能超过72字节" })
  password!: string;
}
