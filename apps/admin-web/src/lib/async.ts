/**
 * 带超时的 Promise 辅助函数
 * 如果任务在 timeoutMs 内未完成，则 reject 并 abort 底层请求。
 *
 * @param task - Promise 或接收 AbortSignal 的任务工厂
 * @param timeoutMs - 超时时间（毫秒）
 * @param errorMessage - 超时时的错误消息
 * @returns 包装后的 Promise
 */
export function withTimeout<T>(
  task: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  timeoutMs: number,
  errorMessage: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  let controller: AbortController | undefined;
  const promise =
    typeof task === "function"
      ? ((controller = new AbortController()), task(controller.signal))
      : task;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(errorMessage));
      controller?.abort();
    }, timeoutMs);
  });
  // 抑制 timeout promise 的未处理拒绝：当主 promise 先 resolve 时，
  // 定时器的 reject 回调可能已经入微任务队列。
  timeoutPromise.catch(() => {
    // 静默抑制未处理的 Promise 拒绝
  });
  return Promise.race([promise, timeoutPromise]).finally(() =>
    clearTimeout(timer!),
  );
}
