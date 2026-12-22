/**
 * @file 响应格式转换拦截器
 *
 * 全局拦截器，将所有成功的响应统一序列化为标准格式：
 * { code: 0, message: 'ok', data: T }
 *
 * 前端可通过 code 字段判断请求是否成功（code === 0 表示成功）
 *
 * BigInt 处理：在单次 JSON.stringify 中通过 replacer 将 BigInt 转为字符串，
 * 避免 JSON.stringify 抛出 TypeError，也避免先递归深拷贝再序列化。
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

/** 循环引用占位符 */
const CIRCULAR_PLACEHOLDER = "[Circular]";

/** JSON Content-Type，与 Express res.json 的默认值一致 */
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/**
 * 判断 value 是否像 Buffer 经 toJSON 后的结果
 *
 * JSON.stringify 会先调用 toJSON 再调用 replacer，Buffer 进入 replacer 时
 * 已变成 { type: "Buffer", data: [...] }，需要回看 holder 上的原始值才能
 * 保留既有的 base64 语义。只在形状匹配时才读取 holder，避免重复触发 getter。
 *
 * @param value - replacer 收到的值
 * @returns 是否为 Buffer#toJSON 的结果
 */
function looksLikeSerializedBuffer(value: object): boolean {
  const record = value as { type?: unknown; data?: unknown };
  return record.type === "Buffer" && Array.isArray(record.data);
}

/**
 * 创建单次 JSON.stringify 使用的 replacer
 *
 * 通过 WeakMap 维护「替换后的容器 → 原始容器」映射，使 Map/Set 替换为
 * 普通对象/数组后仍能识别经过它们形成的循环引用；祖先链在回到父层时
 * 弹出，同一对象在兄弟分支重复出现（DAG）不会被误判为 "[Circular]"。
 *
 * @returns 可交给 JSON.stringify 的 replacer
 */
function createResponseReplacer(): (
  this: object,
  key: string,
  value: unknown,
) => unknown {
  /** 当前序列化路径上的原始容器（祖先链） */
  const ancestors: object[] = [];
  /** 替换后的容器 → 原始容器，用于跨 Map/Set 追踪循环 */
  const aliases = new WeakMap<object, object>();

  return function replacer(
    this: object,
    key: string,
    value: unknown,
  ): unknown {
    if (typeof value === "bigint") return value.toString();
    if (value === null || typeof value !== "object") return value;

    // 兜底：toJSON 被移除或替换时仍按 Buffer 处理
    if (value instanceof Buffer) return value.toString("base64");
    if (looksLikeSerializedBuffer(value)) {
      const original = (this as Record<string, unknown>)[key];
      if (original instanceof Buffer) return original.toString("base64");
    }

    const owner = aliases.get(this) ?? this;
    // 回到父层（或进入兄弟分支）时弹出已离开的祖先；
    // 保留当前 holder 及其祖先，避免把共享引用误判为循环引用
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== owner) {
      ancestors.pop();
    }
    if (ancestors.includes(value)) return CIRCULAR_PLACEHOLDER;

    let result: object = value;
    if (value instanceof Map) {
      result = Object.fromEntries(value) as Record<string, unknown>;
      aliases.set(result, value);
    } else if (value instanceof Set) {
      result = [...value];
      aliases.set(result, value);
    }
    ancestors.push(value);
    return result;
  };
}

/**
 * 将控制器返回值序列化为统一响应 JSON 字符串
 *
 * 单次 JSON.stringify 同时完成包装与类型转换，避免先整树递归深拷贝再由
 * Express 序列化的两遍遍历与额外内存分配：
 * - BigInt → 十进制字符串
 * - Date → 默认 toJSON 的 ISO 字符串
 * - Map → 普通对象，Set → 数组
 * - Buffer → base64 字符串
 * - 循环引用 → "[Circular]"
 *
 * @param data - 已归一化（undefined → null）的控制器返回值
 * @returns 完整的统一响应 JSON 字符串
 */
function serializeResponse(data: unknown): string {
  return JSON.stringify(
    {
      code: 0,
      message: "ok",
      data,
    },
    createResponseReplacer(),
  );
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

/** 拦截器只关心响应对象的这些状态与能力 */
interface HttpResponseLike {
  statusCode?: number;
  headersSent?: boolean;
  getHeader(name: string): string | undefined;
  setHeader(name: string, value: string): void;
}

/**
 * 响应格式转换拦截器
 *
 * 实现 NestJS NestInterceptor 接口，通过 RxJS 操作符
 * 将控制器返回的数据包装并序列化为统一的 ApiResponse JSON 字符串。
 */
@Injectable()
export class ResponseTransformInterceptor<T> implements NestInterceptor<
  T,
  string
> {
  /**
   * 拦截响应并转换格式
   *
   * @param context - 执行上下文
   * @param next - 调用处理器，代表后续的路由处理逻辑
   * @returns 包装并序列化后的统一格式响应
   */
  intercept(context: ExecutionContext, next: CallHandler): Observable<string> {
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
          return of(data as unknown as string);
        }
        // BigInt 在单次 JSON.stringify 中转为字符串，避免抛出 TypeError；
        // undefined 归一为 null，保证 data 字段始终存在。
        const body = serializeResponse(data === undefined ? null : data);
        // 返回预序列化字符串后 Express 会走 res.send 而非 res.json，
        // 这里补上与 res.json 一致的 JSON Content-Type（已有类型不覆盖）。
        if (!response.getHeader("Content-Type")) {
          response.setHeader("Content-Type", JSON_CONTENT_TYPE);
        }
        return of(body);
      }),
    );
  }
}
