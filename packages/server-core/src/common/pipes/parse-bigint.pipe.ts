/**
 * @file BigInt 参数解析管道
 *
 * 将路由参数中的字符串转换为 BigInt，
 * 如果格式无效则抛出 400 错误而非让 BigInt() 崩溃为 500。
 */

import { PipeTransform, Injectable, BadRequestException } from '@nestjs/common';
import { ERROR_CODES } from "@uniplate/contracts";

/**
 * BigInt 路由参数解析管道
 *
 * 用于 @Param('id') 等路由参数，将字符串转换为 BigInt。
 * 如果参数不是有效的整数格式，抛出 400 BadRequestException。
 *
 * @example
 * @Delete(':id')
 * async remove(@Param('id', ParseBigIntPipe) id: bigint) { ... }
 */
@Injectable()
export class ParseBigIntPipe implements PipeTransform<string, bigint> {
  transform(value: string): bigint {
    // 与 IsBigIntId 保持一致：不做 trim，首尾空白一律视为非法
    if (!value || !/^[1-9]\d*$/.test(value)) {
      throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `无效的ID格式: "${value}"` });
    }
    try {
      const parsed = BigInt(value);
      // PostgreSQL int8 上限；超出时 Prisma 会抛 P2023 并变成 500
      if (parsed > 9_223_372_036_854_775_807n) {
        throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `ID 超出取值范围: "${value}"` });
      }
      return parsed;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `无效的ID格式: "${value}"` });
    }
  }
}
