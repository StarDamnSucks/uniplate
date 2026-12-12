/**
 * @file 修改密码请求 DTO
 */

import { ApiProperty } from "@nestjs/swagger";
import {
  IsString,
  Matches,
  MaxLength,
  MinLength,
  Validate,
} from "class-validator";
import {
  IsNotCommonPasswordConstraint,
  MaxByteLength,
} from "@uniplate/server-core";

export class ChangePasswordDto {
  @ApiProperty({ description: "原密码" })
  @IsString()
  @MinLength(1, { message: "请输入原密码" })
  @MaxLength(128, { message: "原密码不能超过128个字符" })
  @MaxByteLength(72, { message: "原密码不能超过72字节" })
  oldPassword!: string;

  @ApiProperty({ description: "新密码" })
  @IsString()
  @MinLength(8, { message: "密码最少8位" })
  @MaxLength(128, { message: "密码不能超过128个字符" })
  @MaxByteLength(72, { message: "密码不能超过72字节" })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message: "密码必须包含字母和数字",
  })
  @Validate(IsNotCommonPasswordConstraint)
  newPassword!: string;
}
