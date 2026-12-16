/**
 * @file 响应格式转换拦截器
 *
 * 全局拦截器，将所有成功的响应统一包装为标准格式：
 * { code: 0, message: 'ok', data: T }
 *
 * 前端可通过 code 字段判断请求是否成功（code === 0 表示成功）
 *
 * BigInt 处理：自动将响应数据中的 BigInt 值转换为字符串，
 * 避免 JSON.stringify 时抛出 TypeError。
 *
 * 特殊响应：
 * - 控制器用 @Res() 自行写响应（headersSent 已为 true）时不再包装/二次写入
 * - 204 No Content 不返回响应体
 * - Node 流（文件下载等）原样透传，不能整体 JSON 包装
 * - undefined 归一为 null，保证响应体始终带 data 字段
 */

import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from "@nestjs/common";
import { Stream } from "node:stream";
import { EMPTY, Observable, mergeMap, of } from "rxjs";

/**
 * 递归转换对象中的 BigInt 为字符串
 *
 * @param obj - 待转换的对象
 * @param seen - 已访问对象集合，防止循环引用导致栈溢出
 * @returns 转换后的对象（BigInt → string）
 */
function convertBigIntToString(obj: unknown, seen = new WeakSet()): unknown {
  if (typeof obj === "bigint") return obj.toString();
  if (obj === null || obj === undefined || typeof obj !== "object") return obj;
  if (obj instanceof Date) return obj;
  if (obj instanceof Buffer) return obj.toString("base64");
  if (seen.has(obj)) return "[Circular]";

  // 仅把当前递归路径上的对象视为循环引用；返回前移除，
  // 允许同一对象在兄弟分支中重复出现而不被误判为 "[Circular]"。
  seen.add(obj);
  try {
    if (obj instanceof Map) {
      return Object.fromEntries(
        [...obj].map(([k, v]) => [k, convertBigIntToString(v, seen)]),
      );
    }
    if (obj instanceof Set) {
      return [...obj].map((v) => convertBigIntToString(v, seen));
    }
    if (Array.isArray(obj)) {
      return obj.map((item) => convertBigIntToString(item, seen));
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = convertBigIntToString(value, seen);
    }
    return result;
  } finally {
    seen.delete(obj);
  }
}

/** 统一 API 响应格式 */
export interface ApiResponse<T> {
  /** 状态码，0 表示成功 */
  code: number;
  /** 响应消息 */
  message: string;
  /** 响应数据 */
  data: T;
}

/** 拦截器只关心响应对象的这两个状态 */
interface HttpResponseLike {
  statusCode?: number;
  headersSent?: boolean;
}

/**
 * 响应格式转换拦截器
 *
 * 实现 NestJS NestInterceptor 接口，通过 RxJS 操作符
 * 将控制器返回的数据包装为统一的 ApiResponse 格式。
 */
@Injectable()
export class ResponseTransformInterceptor<T> implements NestInterceptor<
  T,
  ApiResponse<T>
> {
  /**
   * 拦截响应并转换格式
   *
   * @param context - 执行上下文
   * @param next - 调用处理器，代表后续的路由处理逻辑
   * @returns 包装后的统一格式响应
   */
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const response = context
      .switchToHttp()
      .getResponse<HttpResponseLike>();

    return next.handle().pipe(
      mergeMap((data) => {
        // @Res() 自行写响应：此时响应已发出，再包装会二次写入并报
        // ERR_HTTP_HEADERS_SENT，直接结束流即可。
        if (response.headersSent) {
          return EMPTY;
        }
        // 204 语义上不允许响应体。
        if (response.statusCode === 204) {
          return EMPTY;
        }
        // 文件下载等流式响应必须原样透传，JSON 包装会把流对象序列化掉。
        if (data instanceof Stream) {
          return of(data as unknown as ApiResponse<T>);
        }
        return of({
          code: 0,
          message: "ok",
          // 自动将 BigInt 转换为字符串，避免 JSON.stringify 抛出 TypeError；
          // undefined 归一为 null，保证 data 字段始终存在。
          data: convertBigIntToString(
            data === undefined ? null : data,
          ) as T,
        });
      }),
    );
  }
}
