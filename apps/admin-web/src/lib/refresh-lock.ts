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
 * 写入租约后的稳定窗口（含随机抖动）。
 *
 * localStorage 没有原子 CAS：「读 → 写 → 再读」在两个标签页同时读到空闲时
 * 会双双写回自己并通过校验。写入后先等一个随机窗口再校验，后写者的值已经
 * 落盘，先写者会读到对方的 owner 并退让，从而把并发刷新收敛为单标签页。
 * 抖动用于打破两个标签页同时重试的对称性，避免反复撞车。
 */
const LEASE_SETTLE_MIN_MS = 60;
const LEASE_SETTLE_JITTER_MS = 60;

/** 等待他人租约时的轮询间隔 */
const LEASE_POLL_INTERVAL_MS = 100;

/**
 * 跨标签页刷新锁
 *
 * 优先使用 Web Locks API 串行化同一浏览器内的 /auth/refresh 请求。
 * Web Locks 只在安全上下文（HTTPS/localhost）可用；内网 HTTP 部署时
 * 退化为 localStorage 租约，避免两个标签页同时轮换 Refresh Token
 * 导致其中一方被登出。
 *
 * 已知限制（#16）：localStorage 没有原子 CAS，租约获取是
 * 「读 → 写 → 稳定窗口 → 再读」。若竞争者的写入恰好落在先写者二次校验
 * 之后，两个标签页仍可能同时进入临界区：服务端单会话策略只允许一个刷新
 * 成功，另一个清会话跳登录，重新登录后又会把成功者踢下线。影响仅限
 * 无 Web Locks 的非安全上下文，表现为互踢/重登，不会写脏数据。fence +
 * 随机稳定窗口已把窗口压到毫秒级；彻底消除需要 BroadcastChannel 选主或
 * IndexedDB 事务 CAS，成本高于该 P3 风险，故记录为已知限制。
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

/** localStorage 租约：owner:expires:fence（兼容旧格式 owner:expires） */
interface RefreshLease {
  /** 持有者标识 */
  owner: string;
  /** 过期时间戳（ms） */
  expires: number;
  /** 单调递增的 fencing token，后写者一定大于先写者读到的值 */
  fence: number;
}

/** 读取当前租约持有者（过期视为空闲） */
function readLease(): RefreshLease | null {
  try {
    const raw = localStorage.getItem(LEASE_KEY);
    if (!raw) return null;
    const chunks = raw.split(":");
    if (chunks.length < 2) return null;
    const owner = chunks[0];
    const expires = Number(chunks[1]);
    const fence = chunks.length > 2 ? Number(chunks[2]) : 0;
    if (!owner || !Number.isFinite(expires)) return null;
    return { owner, expires, fence: Number.isFinite(fence) ? fence : 0 };
  } catch {
    return null;
  }
}

function writeLease(owner: string, expires: number, fence: number): void {
  try {
    localStorage.setItem(LEASE_KEY, `${owner}:${expires}:${fence}`);
  } catch {
    // 隐私模式等场景写入失败：退化为无锁
  }
}

/** 只释放自己的租约：不能删掉已由更高 fence 接管的租约 */
function releaseLease(owner: string, fence: number): void {
  try {
    const current = readLease();
    if (current?.owner === owner && current.fence === fence) {
      localStorage.removeItem(LEASE_KEY);
    }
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

/** 可被假计时器驱动的等待 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 稳定窗口：基础值加随机抖动，打破并发标签页的对称性 */
function settleDelay(): number {
  return (
    LEASE_SETTLE_MIN_MS + Math.floor(Math.random() * LEASE_SETTLE_JITTER_MS)
  );
}

/**
 * localStorage 租约实现（非安全上下文降级）
 *
 * 获取流程：读租约 → 写自己的租约（带单调 fence）→ 等待稳定窗口 →
 * 二次校验仍持有才进入临界区。并发写入者若在窗口内落盘，先写者会读到
 * 对方的 owner 从而退让，不会两个标签页同时刷新。
 *
 * 残余风险：localStorage 没有原子 CAS，若竞争者的写入恰好晚于二次校验，
 * 仍可能双双进入。fence + 随机稳定窗口已把该窗口压到毫秒级，且服务端
 * 单会话策略只会让其中一个刷新成功，另一个被登出（见文件头「已知限制」）。
 */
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
    const now = Date.now();
    // 他人持有未过期租约：等待其释放或过期，不要覆盖
    if (current && current.owner !== owner && current.expires > now) {
      await sleep(Math.min(LEASE_POLL_INTERVAL_MS, current.expires - now));
      continue;
    }

    // fence 单调递增：即使时钟回拨，后写者也大于读到的值
    const fence = Math.max(now, (current?.fence ?? 0) + 1);
    writeLease(owner, now + LEASE_TTL_MS, fence);

    // 等稳定窗口再做二次校验：并发写入者若已落盘，这里会读到对方
    await sleep(settleDelay());

    const confirmed = readLease();
    if (confirmed?.owner === owner && confirmed.fence === fence) {
      try {
        return await task();
      } finally {
        releaseLease(owner, fence);
      }
    }
    // 校验失败说明有并发写入者胜出：回到循环等待对方释放
  }

  // 等锁超时：抛出可识别的 AbortError，由 api.ts 决定重试/提示
  throw new RefreshLockTimeoutError();
}
