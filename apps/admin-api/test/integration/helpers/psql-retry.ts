/**
 * @file psql 执行结果分类与有限重试
 *
 * 集成测试的 PostgreSQL 容器刚启动时，TCP 端口可能尚未接受连接
 * （connection refused / starting up）。只有这类连接错误可以安全重试；
 * SQL 或迁移脚本本身的错误必须立即失败，不能被重试掩盖。
 * 调用方通过 psql --single-transaction 保证失败时整体回滚，
 * 因此连接中断后的整段重试不会撞到已执行过的 DDL。
 */

/** psql 单次执行结果（与 Testcontainers ExecResult 的字段兼容） */
export interface PsqlExecResult {
  exitCode: number;
  output: string;
}

/** 可重试的连接类错误特征 */
const RETRYABLE_PATTERNS: readonly RegExp[] = [
  /connection refused/i,
  /could not connect to server/i,
  /the database system is starting up/i,
  /not yet accepting connections/i,
  /server closed the connection unexpectedly/i,
  /connection reset by peer/i,
];

/**
 * 判断 psql 输出是否属于可重试的连接类错误。
 *
 * @param output psql 的 stdout/stderr 合并输出
 * @returns 命中连接类错误特征时为 true
 */
export function isRetryablePsqlError(output: string): boolean {
  return RETRYABLE_PATTERNS.some((pattern) => pattern.test(output));
}

/** 重试选项 */
export interface PsqlRetryOptions {
  /** 最大尝试次数（含首次），默认 5 */
  maxAttempts?: number;
  /** 每次重试前的等待毫秒数，默认 1000 */
  delayMs?: number;
  /** 注入的等待实现，便于单测；默认 setTimeout */
  sleep?: (ms: number) => Promise<void>;
}

/** 执行结果（附带实际尝试次数） */
export interface PsqlRetryResult extends PsqlExecResult {
  attempts: number;
}

/**
 * 执行 psql，仅在连接类错误上有限重试。
 *
 * @param exec 单次执行函数（通常包装容器内 psql）
 * @param options 重试选项
 * @returns 成功时的执行结果与尝试次数
 * @throws 非连接类错误或重试耗尽时抛出最后一次输出
 */
export async function execPsqlWithRetry(
  exec: () => Promise<PsqlExecResult>,
  options: PsqlRetryOptions = {},
): Promise<PsqlRetryResult> {
  const maxAttempts = options.maxAttempts ?? 5;
  const delayMs = options.delayMs ?? 1000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let last: PsqlExecResult = { exitCode: -1, output: "未执行" };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await exec();
    if (last.exitCode === 0) {
      return { ...last, attempts: attempt };
    }
    // 非连接类错误（SQL/迁移失败）立即失败；最后一次尝试也不再等待
    if (!isRetryablePsqlError(last.output) || attempt === maxAttempts) {
      break;
    }
    await sleep(delayMs);
  }

  throw new Error(`psql 迁移失败 (exit ${last.exitCode}):\n${last.output}`);
}
