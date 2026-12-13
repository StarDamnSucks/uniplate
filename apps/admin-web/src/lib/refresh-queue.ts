/** 刷新等待队列中的单个请求 */
interface RefreshWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * 401 刷新并发队列
 *
 * 同一时刻只允许一个刷新请求；其余 401 请求排队，刷新成功后统一重放，
 * 刷新失败则统一 reject。
 */
export class RefreshQueue {
  private isRefreshing = false;
  private waiters: RefreshWaiter[] = [];

  /** 是否正在刷新 */
  get refreshing(): boolean {
    return this.isRefreshing;
  }

  /** 开始刷新；若已在刷新中返回 false */
  start(): boolean {
    if (this.isRefreshing) return false;
    this.isRefreshing = true;
    return true;
  }

  /** 加入等待队列 */
  enqueue(waiter: RefreshWaiter): void {
    this.waiters.push(waiter);
  }

  /** 刷新成功，唤醒全部等待请求 */
  resolveAll(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(({ resolve }) => resolve());
  }

  /** 刷新失败，拒绝全部等待请求 */
  rejectAll(error: unknown): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(({ reject }) => reject(error));
  }

  /** 结束刷新状态 */
  finish(): void {
    this.isRefreshing = false;
  }
}
