/** 等待刷新锁的最长时间，避免其他标签页冻结持锁导致 401 队列永久挂起 */
export const REFRESH_LOCK_TIMEOUT_MS = 15_000;

/**
 * 二次重试使用的短锁超时。
 *
 * 首次等锁已可能耗掉 15s，若重试仍按 15s 等锁，叠加刷新请求本身会逼近
 * axios 的 30s 超时，排队请求在此期间全部挂起。重试只用于「持锁标签页刚好
 * 完成轮换」这一瞬间，2~3s 足够覆盖。
 */
export const REFRESH_LOCK_RETRY_TIMEOUT_MS = 3_000;

/** Web Locks 不可用时的 localStorage 租约键与租期 */
const LEASE_KEY = "uniplate-auth-refresh-lock";
/**
 * 租约必须长于 axios 30s 超时：否则慢刷新期间其他标签页会抢锁，
 * 两个标签页并发 POST /auth/refresh，服务端单会话策略会踢掉其中一个。
 */
export const LEASE_TTL_MS = 45_000;

/**
 * 跨标签页刷新锁
 *
 * 优先使用 Web Locks API 串行化同一浏览器内的 /auth/refresh 请求。
 * Web Locks 只在安全上下文（HTTPS/localhost）可用；内网 HTTP 部署时
 * 退化为 localStorage 租约，避免两个标签页同时轮换 Refresh Token
 * 导致其中一方被登出。
 *
 * 超时只约束“排队等锁”阶段；拿到锁后不再中止任务。
 */
export async function withRefreshLock<T>(
  task: () => Promise<T>,
  timeoutMs: number = REFRESH_LOCK_TIMEOUT_MS,
): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) {
    return withWebLock(locks, task, timeoutMs);
  }
  return withLeaseLock(task, timeoutMs);
}

async function withWebLock<T>(
  locks: LockManager,
  task: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await locks.request(
      "uniplate-auth-refresh",
      { signal: controller.signal },
      () => {
        clearTimeout(timer);
        return task();
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

/** localStorage 是否可用（隐私模式/测试环境可能不可用） */
function isStorageUsable(): boolean {
  try {
    const probe = "__uniplate_lock_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** 读取当前租约持有者（过期视为空闲） */
function readLease(): { owner: string; expires: number } | null {
  try {
    const raw = localStorage.getItem(LEASE_KEY);
    if (!raw) return null;
    const index = raw.lastIndexOf(":");
    if (index <= 0) return null;
    const owner = raw.slice(0, index);
    const expires = Number(raw.slice(index + 1));
    return Number.isFinite(expires) ? { owner, expires } : null;
  } catch {
    return null;
  }
}

function writeLease(owner: string, expires: number): void {
  try {
    localStorage.setItem(LEASE_KEY, `${owner}:${expires}`);
  } catch {
    // 隐私模式等场景写入失败：退化为无锁
  }
}

function releaseLease(owner: string): void {
  try {
    const current = readLease();
    if (current?.owner === owner) localStorage.removeItem(LEASE_KEY);
  } catch {
    // 忽略
  }
}

/** 刷新锁等待超时（name 保持 AbortError，便于复用取消分支） */
export class RefreshLockTimeoutError extends DOMException {
  readonly reason = "REFRESH_LOCK_TIMEOUT";

  constructor() {
    super("refresh lock timeout", "AbortError");
  }
}

/** 从刷新错误中提取 HTTP 状态码 */
function getResponseStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | undefined)?.response
    ?.status;
}

/**
 * 存储不可用时的降级：无法跨标签协调，若首次刷新 401/403，
 * 短暂等待后重试一次，给持锁标签页留出轮换 Cookie 的时间。
 */
async function runWithoutLock<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    const status = getResponseStatus(error);
    if (status !== 401 && status !== 403) throw error;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return task();
  }
}

/** localStorage 租约实现（非安全上下文降级） */
async function withLeaseLock<T>(
  task: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  // 存储不可用时无法跨标签协调：至少对 401/403 做一次延迟重试
  if (!isStorageUsable()) return runWithoutLock(task);

  const owner = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const current = readLease();
    if (!current || current.expires <= Date.now()) {
      writeLease(owner, Date.now() + LEASE_TTL_MS);
      // 二次确认：并发写入时只有最后写入者能继续
      if (readLease()?.owner === owner) {
        try {
          return await task();
        } finally {
          releaseLease(owner);
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // 等锁超时：抛出可识别的 AbortError，由 api.ts 决定重试/提示
  throw new RefreshLockTimeoutError();
}
