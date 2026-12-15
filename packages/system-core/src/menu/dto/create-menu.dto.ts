/**
 * @file 创建菜单请求 DTO
 *
 * 定义创建菜单接口的请求参数结构，使用 class-validator 进行参数校验
 */

import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsNumber,
  IsInt,
  IsIn,
  MaxLength,
  Max,
  Matches,
  Validate,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigIntId, Trim } from "@uniplate/server-core";
import { Transform, Type } from "class-transformer";
import { MENU_TYPE, MENU_TYPE_VALUES, STATUS, STATUS_VALUES } from "@uniplate/contracts";

/** 创建菜单请求数据传输对象 */
export class CreateMenuDto {
  @ApiProperty({ description: "菜单名称" })
  @Trim()
  @IsNotEmpty({ message: "菜单名称不能为空" })
  @IsString()
  @MaxLength(64, { message: "菜单名称不能超过64个字符" })
  menuName!: string;

  @ApiPropertyOptional({
    description: "菜单类型(0目录 1菜单 2按钮)",
    enum: [...MENU_TYPE_VALUES],
    default: MENU_TYPE.DIRECTORY,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsIn(MENU_TYPE_VALUES, {
    message: "菜单类型必须为 0(目录)、1(菜单) 或 2(按钮)",
  })
  menuType?: number;

  @ApiPropertyOptional({ description: "显示排序", default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Max(2_147_483_647, { message: "显示排序超出允许范围" })
  orderNum?: number;

  @ApiPropertyOptional({ description: "路由名称" })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: "路由名称不能超过255个字符" })
  routerName?: string;

  @ApiPropertyOptional({ description: "父菜单ID", default: "0" })
  @ValidateIf((o: CreateMenuDto) => o.parentId !== undefined)
  @Transform(({ value }) => (value === null ? value : String(value)))
  @IsBigIntId({
    allowZero: true,
    message: "父菜单ID必须为非负整数字符串且不能超出 int8 范围",
  })
  parentId?: string;

  @ApiPropertyOptional({
    description: "路由路径",
    type: String,
    nullable: true,
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(255, { message: "路由路径不能超过255个字符" })
  // M4: 校验路由路径，排除 javascript:/data:/vbscript: 等危险协议
  @Validate(
    (value: string) => {
      if (!value) return true;
      return !/^(javascript|data|vbscript):/i.test(value.trim());
    },
    { message: "路由路径不能使用 javascript:/data:/vbscript: 等危险协议" },
  )
  path?: string | null;

  @ApiPropertyOptional({
    description: "权限标识",
    type: String,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128, { message: "权限标识不能超过128个字符" })
  // L9: 校验权限标识格式，如 system:menu:add
  @Matches(/^[a-z]+:[a-z]+:[a-z]+$/, {
    message: "权限标识格式必须为 module:resource:action（如 system:menu:add）",
  })
  permission?: string | null;

  @ApiPropertyOptional({ description: "元信息(JSON字符串)", default: "{}" })
  @IsOptional()
  @IsString()
  @MaxLength(1024, { message: "元信息不能超过1024个字符" })
  @Validate(
    (value: string) => {
      // H9: 校验 metaInfo 必须为合法 JSON
      try {
        JSON.parse(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "元信息必须为合法的 JSON 字符串" },
  )
  metaInfo?: string;

  @ApiPropertyOptional({
    description: "状态(1启用 0停用)",
    enum: [...STATUS_VALUES],
    default: STATUS.ENABLED,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(启用)" })
  status?: number;

  @ApiPropertyOptional({ description: "备注", type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(256, { message: "备注不能超过256个字符" })
  remark?: string | null;
}
