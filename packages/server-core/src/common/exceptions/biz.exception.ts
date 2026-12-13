/**
 * @file 业务异常
 *
 * 携带业务错误码的 HttpException。全局异常过滤器会把 `code` 写进响应体，
 * HTTP 状态码仍用于传输语义（401/403/404...），两者互不替代。
 */

import { HttpException, HttpStatus } from "@nestjs/common";
import { ERROR_CODES, type ErrorCode } from "@uniplate/contracts";

/** 带业务错误码的异常 */
export class BizException extends HttpException {
  /** 业务错误码 */
  readonly bizCode: ErrorCode;

  /**
   * @param bizCode - 业务错误码（见 @uniplate/contracts 的 ERROR_CODES）
   * @param message - 面向用户的错误消息
   * @param status - HTTP 状态码，默认 400
   */
  constructor(
    bizCode: ErrorCode,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
  ) {
    super({ code: bizCode, message }, status);
    this.bizCode = bizCode;
  }
}

/** 认证失败（401）：凭据错误、token 无效等 */
export class AuthException extends BizException {
  constructor(
    bizCode: ErrorCode = ERROR_CODES.AUTH_TOKEN_INVALID,
    message = "认证失败，请重新登录",
  ) {
    super(bizCode, message, HttpStatus.UNAUTHORIZED);
  }
}
