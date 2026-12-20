/**
 * @file 错误聚合上报接口
 *
 * server-core 的全局异常过滤器只依赖这个最小接口，不感知 Sentry、GlitchTip
 * 或具体 HTTP 传输。具体上报器在 admin-api 中装配，并只在 production
 * （staging 同样以 NODE_ENV=production 运行）且配置 DSN 时启用。
 *
 * 过滤器传给 `ErrorReporter.report` 的 payload 是脱敏后的白名单字段：
 * 不包含原始请求对象、headers、cookies、请求体或查询串。
 */

/** 一次异常上报的请求上下文（仅保留可安全上报的字段） */
export interface ErrorReportContext {
  /** 最终响应状态码 */
  statusCode: number;
  /** 请求 ID（合法的 X-Request-Id 或中间件生成的 UUID） */
  requestId?: string;
  /** 路由模板；取不到时退化为不含查询串的 path */
  route?: string;
  /** HTTP 方法 */
  method?: string;
  /** 当前登录用户 ID；未认证时省略 */
  userId?: string;
}

/** 脱敏后的异常上报数据 */
export interface ErrorReport {
  /** 异常类型，如 Error / PrismaClientKnownRequestError */
  type: string;
  /** 脱敏后的异常消息（单行） */
  message: string;
  /** 脱敏后的多行堆栈；无堆栈时省略 */
  stack?: string;
  /** 请求上下文 */
  context: ErrorReportContext;
}

/** 错误聚合上报器 */
export interface ErrorReporter {
  /**
   * 上报一条已脱敏的异常
   *
   * 实现方应自行吞掉传输异常，不得影响错误响应；调用方也会兜底捕获同步/异步失败。
   *
   * @param report - 脱敏后的异常与请求上下文
   */
  report(report: ErrorReport): void;
}

/** 无操作上报器：未配置 DSN 或非生产环境时使用 */
export const NOOP_ERROR_REPORTER: ErrorReporter = Object.freeze({
  report: () => undefined,
});

/** 错误聚合上报器 DI token */
export const ERROR_REPORTER = Symbol("ERROR_REPORTER");
