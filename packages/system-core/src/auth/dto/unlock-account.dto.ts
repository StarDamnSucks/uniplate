/**
 * @file 解除登录锁定 DTO
 */
import { IsNotEmpty, IsString, MaxLength } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import { Trim } from "@uniplate/server-core";

/** 解除登录锁定请求 */
export class UnlockAccountDto {
  @ApiProperty({ description: "用户名", example: "admin" })
  @Trim()
  @IsNotEmpty({ message: "用户名不能为空" })
  @IsString()
  @MaxLength(64, { message: "用户名不能超过64个字符" })
  username!: string;
}

/** 解除登录锁定响应 */
export class UnlockAccountResponseDto {
  @ApiProperty({ description: "是否成功", example: true })
  success!: boolean;

  @ApiProperty({ description: "清理的失败计数键数量", example: 3 })
  cleared!: number;
}
