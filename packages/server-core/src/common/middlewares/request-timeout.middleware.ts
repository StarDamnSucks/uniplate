/**
 * @file 请求级超时中间件
 *
 * 为每个请求设置一个总时长上限：超时后返回统一的 503 错误体并结束响应，
 * 避免慢查询、悬挂的外部调用或客户端慢速上传长期占用连接与工作线程。
 *
 * 与 Node 的 `server.requestTimeout`（限制接收请求的时长）不同，这里覆盖
 * 从进入管线到响应完成的全过程；`0` 表示关闭。
 */

import { ERROR_CODES } from "@uniplate/contracts";
import type { NextFunction, Request, Response } from "express";

/**
 * 创建请求级超时中间件
 *
 * @param timeoutMs - 超时毫秒数；非正数表示关闭
 * @returns Express 中间件
 */
export function createRequestTimeoutMiddleware(timeoutMs: number) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      next();
      return;
    }

    const timer = setTimeout(() => {
      // 响应已开始发送时无法再改写状态码，只能断开连接
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.status(503).json({
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message: "请求处理超时，请稍后重试",
        data: null,
      });
    }, timeoutMs);
    // 不要因为一个待处理的定时器阻止进程退出
    timer.unref?.();

    const clear = () => clearTimeout(timer);
    res.once("finish", clear);
    res.once("close", clear);
    next();
  };
}
