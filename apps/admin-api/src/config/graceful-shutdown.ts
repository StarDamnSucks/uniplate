/**
 * @file 优雅关闭编排
 *
 * Nest 11 的默认关闭顺序为 onModuleDestroy（释放 Prisma/Redis）→ dispose（关闭 HTTP）
 * → onApplicationShutdown（日志队列 drain），与审计日志可靠投递的期望顺序相反。
 * 入口层因此在收到终止信号后显式编排：
 * 1. 关闭 HTTP 监听并等待在途请求结束；
 * 2. 并发 drain 操作日志与登录日志（都在数据库连接释放前完成）；
 * 3. 调用 app.close() 触发资源释放与追踪数据 flush。
 */

import { Logger, ShutdownSignal } from "@nestjs/common";

/** 优雅关闭所需的 HTTP 服务最小接口（便于单测替换） */
export interface ClosableHttpServer {
  /** 是否正在监听端口 */
  readonly listening: boolean;
  /** 停止监听并在全部活动连接结束后触发回调 */
  close(callback: (error?: Error) => void): unknown;
  /** 主动关闭空闲的 keep-alive 连接（Node 19+） */
  closeIdleConnections?(): void;
}

/** 优雅关闭步骤 */
export interface GracefulShutdownOptions {
  /** Nest HTTP 服务；未监听时跳过关闭 */
  httpServer?: ClosableHttpServer;
  /** 所有需要在数据库连接释放前排空的日志队列 */
  drains: ReadonlyArray<() => Promise<void>>;
  /** 关闭应用并释放 Prisma/Redis 等资源 */
  closeApp: () => Promise<void>;
  /** 在关闭 HTTP 监听前同步执行（例如标记 readiness 摘流） */
  onShutdownStart?: () => void;
}

/** 信号注册所需的最小进程接口（便于单测注入） */
export interface ShutdownProcess {
  /** 当前进程 ID */
  readonly pid: number;
  /** 注册信号监听 */
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  /** 移除信号监听 */
  removeListener(signal: NodeJS.Signals, listener: () => void): unknown;
  /** 重新向自身投递信号以保留默认退出语义 */
  kill(pid: number, signal: NodeJS.Signals): boolean;
  /** 异常退出 */
  exit(code: number): never;
}

/** 信号注册选项 */
export interface RegisterGracefulShutdownOptions extends GracefulShutdownOptions {
  /** 默认当前进程；测试可注入假进程 */
  process?: ShutdownProcess;
  /** 默认与 Nest enableShutdownHooks 相同的终止信号集合 */
  signals?: readonly NodeJS.Signals[];
}

/** 默认与 Nest enableShutdownHooks 保持一致的终止信号集合 */
const DEFAULT_SIGNALS: readonly NodeJS.Signals[] =
  Object.values(ShutdownSignal);

/**
 * 关闭 HTTP 监听并等待全部在途请求完成
 *
 * `server.close()` 立即停止接收新连接；Node 19+ 会自动关闭空闲的 keep-alive
 * 连接，并在所有活动连接结束后触发回调。这里再显式关闭空闲连接缩短等待。
 * 未监听或已经停止时直接忽略。
 *
 * @param server - Nest HTTP 服务
 */
export async function closeHttpServer(
  server?: ClosableHttpServer,
): Promise<void> {
  if (!server?.listening) return;

  await new Promise<void>((resolve, reject) => {
    const closeIdle = server.closeIdleConnections?.bind(server);
    // close() 只清理调用瞬间已经空闲的连接；在途请求完成后连接才会变为空闲，
    // 定时再清理一次可避免继续等待 keepAliveTimeout（默认 5s）才关闭监听。
    let idleTimer: NodeJS.Timeout | undefined;
    if (closeIdle) {
      closeIdle();
      idleTimer = setInterval(closeIdle, 25);
      idleTimer.unref?.();
    }

    try {
      server.close((error) => {
        if (idleTimer) clearInterval(idleTimer);
        if (
          error &&
          (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING"
        ) {
          reject(error);
          return;
        }
        resolve();
      });
    } catch (error) {
      if (idleTimer) clearInterval(idleTimer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * 按「停止接收请求 → drain 日志 → 释放连接」执行优雅关闭
 *
 * 所有步骤都会尝试执行：即使某个步骤失败，也继续等待其余日志队列并关闭应用，
 * 避免资源泄漏；全部结束后再抛出错误供调用方记录并以非零码退出。
 *
 * @param options - 关闭步骤与依赖
 */
export async function shutdownGracefully(
  options: GracefulShutdownOptions,
): Promise<void> {
  const errors: unknown[] = [];

  try {
    options.onShutdownStart?.();
  } catch (error) {
    errors.push(error);
  }

  try {
    await closeHttpServer(options.httpServer);
  } catch (error) {
    errors.push(error);
  }

  // 并发等待多个日志队列，保证最坏 drain 时间仍是单个队列的 20s 上限
  const results = await Promise.allSettled(
    options.drains.map((drain) => Promise.resolve().then(drain)),
  );
  for (const result of results) {
    if (result.status === "rejected") errors.push(result.reason);
  }

  try {
    await options.closeApp();
  } catch (error) {
    errors.push(error);
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "优雅关闭过程中有多个步骤失败");
  }
}

/**
 * 注册优雅关闭信号监听
 *
 * 行为与 Nest 的 shutdown hooks 对齐：只处理首个信号，关闭完成后移除监听并
 * 重新投递原信号，让进程按信号语义退出；关闭失败则以退出码 1 退出。
 *
 * @param options - 关闭步骤与可选的进程/信号注入
 * @returns 手动移除监听器的函数（通常无需调用）
 */
export function registerGracefulShutdown(
  options: RegisterGracefulShutdownOptions,
): () => void {
  const proc = options.process ?? process;
  const signals = options.signals ?? DEFAULT_SIGNALS;
  const logger = new Logger("GracefulShutdown");
  const listeners = new Map<NodeJS.Signals, () => void>();
  let stopping = false;

  const removeListeners = () => {
    for (const [signal, listener] of listeners) {
      proc.removeListener(signal, listener);
    }
    listeners.clear();
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    logger.log(`收到 ${signal}，开始优雅关闭`);
    void shutdownGracefully(options).then(
      () => {
        removeListeners();
        proc.kill(proc.pid, signal);
      },
      (error: unknown) => {
        logger.error(
          "优雅关闭失败",
          error instanceof Error
            ? (error.stack ?? error.message)
            : String(error),
        );
        proc.exit(1);
      },
    );
  };

  for (const signal of signals) {
    const listener = () => handleSignal(signal);
    listeners.set(signal, listener);
    proc.on(signal, listener);
  }

  return removeListeners;
}
