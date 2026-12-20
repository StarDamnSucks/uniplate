/**
 * @file E2E 管理员共享会话（worker 级）
 *
 * 目的：减少每个用例重复登录（bcrypt + 登录日志 + 会话写库），同时严格遵守
 * 单会话策略（#329）：
 * - 会话只存在于当前 worker 进程的内存中，不落盘、不跨 shard / worker 共享，
 *   因此不会互相覆盖 `sys_user.refreshTokenHash`。
 * - 管理员 refresh token 只由本模块持有的 APIRequestContext 轮换；浏览器
 *   上下文拿到的是它的 cookie 以及访问令牌（通过拦截 `/api/auth/refresh`
 *   下发），不会自行轮换 Refresh Token。
 * - 任何外部因素（例如用例显式重新登录 admin 或登出）让共享会话失效时，
 *   下一次取令牌会先验证 `/auth/me`，再尝试 refresh，最后回退为重新登录。
 *
 * 关键约束：`refresh_token` 在单会话策略下每次刷新都会轮换，旧 token 在
 * 同一 token family 内重放会触发复用检测并吊销当前会话。因此浏览器侧绝不
 * 能把过期的共享 refresh token 直接发给后端。
 */
import {
  type APIRequestContext,
  type BrowserContext,
  type Cookie,
  type Route,
  request as playwrightRequest,
} from "@playwright/test";
import {
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  E2E_API_URL,
} from "../../shared/e2e-env";

/** 登录 / 刷新接口响应体（与前端 LoginResponse 对应） */
interface LoginResponseData {
  accessToken: string;
  csrfToken?: string;
}

/** 共享会话快照：访问令牌 + 当前有效的认证 Cookie */
export interface AdminSessionSnapshot {
  accessToken: string;
  cookies: Cookie[];
}

const REFRESH_COOKIE = "refresh_token";
const CSRF_COOKIE = "csrf_token";

/** 当前进程内的共享会话状态（每个 Playwright worker 独立一份） */
let apiContext: APIRequestContext | null = null;
let cachedAccessToken: string | null = null;
/**
 * 历史上属于共享会话的 Refresh Token。
 *
 * 用于识别仍持有共享会话的浏览器上下文：即使共享会话已经刷新多次，旧
 * 上下文里的 refresh cookie 仍能命中这里，从而拿到最新访问令牌（不会把
 * 旧 token 发给后端触发复用检测）。
 */
const knownRefreshTokens = new Set<string>();

/** 串行化共享会话的读取/刷新/登录，避免并发请求同时轮换 Refresh Token */
let exclusiveQueue: Promise<void> = Promise.resolve();

/** 安装过刷新拦截的浏览器上下文（弱引用，上下文关闭后自动回收） */
const routedContexts = new WeakSet<BrowserContext>();

/** 串行执行共享会话操作 */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = exclusiveQueue.then(task, task);
  exclusiveQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** 判断账号密码是否为默认管理员（仅这类登录复用共享会话） */
export function isDefaultAdminCredentials(
  username: string,
  password: string,
): boolean {
  return username === E2E_ADMIN_USERNAME && password === E2E_ADMIN_PASSWORD;
}

/** 解析响应体里的 data 字段（兼容统一包装与裸响应） */
async function readLoginResponse(
  response: Awaited<ReturnType<APIRequestContext["post"]>>,
): Promise<LoginResponseData | null> {
  if (!response.ok()) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const envelope = body as { data?: unknown } | null;
  const data = (
    envelope && typeof envelope === "object" && "data" in envelope
      ? envelope.data
      : body
  ) as Partial<LoginResponseData> | null;
  if (!data || typeof data.accessToken !== "string" || !data.accessToken) {
    return null;
  }
  return {
    accessToken: data.accessToken,
    ...(typeof data.csrfToken === "string"
      ? { csrfToken: data.csrfToken }
      : {}),
  };
}

/** 惰性创建独立的 APIRequestContext（保存管理员 Cookie 的权威副本） */
async function ensureApiContext(): Promise<APIRequestContext> {
  apiContext ??= await playwrightRequest.newContext({
    baseURL: E2E_API_URL,
  });
  return apiContext;
}

/** 读取当前 Cookie 快照，并记录所有见过的 Refresh Token */
async function readCookies(api: APIRequestContext): Promise<Cookie[]> {
  const state = await api.storageState();
  for (const cookie of state.cookies) {
    if (
      (cookie.name === REFRESH_COOKIE ||
        cookie.name === `__Host-${REFRESH_COOKIE}`) &&
      cookie.value
    ) {
      knownRefreshTokens.add(cookie.value);
    }
  }
  return state.cookies;
}

/** 用 Cookie 中的 CSRF Token 调用刷新接口，成功返回新的访问令牌 */
async function tryRefresh(api: APIRequestContext): Promise<string | null> {
  const cookies = await readCookies(api);
  const csrf = cookies.find(
    (cookie) =>
      cookie.name === CSRF_COOKIE || cookie.name === `__Host-${CSRF_COOKIE}`,
  )?.value;
  if (!csrf) return null;

  const response = await api.post("/auth/refresh", {
    headers: { "X-CSRF-Token": csrf },
    data: {},
  });
  const data = await readLoginResponse(response);
  if (!data) return null;

  cachedAccessToken = data.accessToken;
  await readCookies(api);
  return data.accessToken;
}

/** 真正登录一次管理员账号，返回访问令牌 */
async function loginFresh(api: APIRequestContext): Promise<string> {
  const response = await api.post("/auth/login", {
    data: {
      username: E2E_ADMIN_USERNAME,
      password: E2E_ADMIN_PASSWORD,
    },
  });
  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch {
    bodyText = "(读取失败)";
  }
  const data = await readLoginResponse(response);
  if (!data) {
    throw new Error(
      `[admin-session] 管理员共享会话登录失败（${response.status()} ${response.statusText()}）：${bodyText.slice(0, 500)}`,
    );
  }
  cachedAccessToken = data.accessToken;
  await readCookies(api);
  return data.accessToken;
}

/** 在串行区内确保共享会话可用，返回最新快照 */
async function ensureSessionUnlocked(): Promise<AdminSessionSnapshot> {
  const api = await ensureApiContext();

  // 1. 已缓存的访问令牌仍然有效：直接复用（探测 /auth/me 以感知外部登出/改密）
  if (cachedAccessToken) {
    const me = await api.get("/auth/me", {
      headers: { Authorization: `Bearer ${cachedAccessToken}` },
    });
    if (me.ok()) {
      return {
        accessToken: cachedAccessToken,
        cookies: await readCookies(api),
      };
    }
    cachedAccessToken = null;
  }

  // 2. 访问令牌缺失/失效：用手里的 Refresh Token 轮换一次
  const before = await readCookies(api);
  const hasRefresh = before.some(
    (cookie) =>
      (cookie.name === REFRESH_COOKIE ||
        cookie.name === `__Host-${REFRESH_COOKIE}`) &&
      cookie.value,
  );
  if (hasRefresh) {
    const refreshed = await tryRefresh(api);
    if (refreshed) {
      return {
        accessToken: refreshed,
        cookies: await readCookies(api),
      };
    }
  }

  // 3. Refresh Token 也失效（被外部登录/登出覆盖）：重新登录管理员
  cachedAccessToken = null;
  const token = await loginFresh(api);
  return {
    accessToken: token,
    cookies: await readCookies(api),
  };
}

/** 获取最新共享会话快照（访问令牌 + Cookie） */
export function getAdminSession(): Promise<AdminSessionSnapshot> {
  return runExclusive(ensureSessionUnlocked);
}

/** 获取管理员访问令牌（不发起真实登录，除非共享会话已完全失效） */
export async function getAdminAccessToken(): Promise<string> {
  const session = await getAdminSession();
  return session.accessToken;
}

/** 从 Cookie 请求头中读取指定 Cookie 值 */
function readCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return part.slice(index + 1).trim();
  }
  return null;
}

/** 判断请求是否携带共享会话的 Refresh Token */
function carriesSharedRefreshToken(
  cookieHeader: string | undefined,
): boolean {
  if (!cookieHeader) return false;
  for (const name of [REFRESH_COOKIE, `__Host-${REFRESH_COOKIE}`]) {
    const value = readCookieValue(cookieHeader, name);
    if (value && knownRefreshTokens.has(value)) return true;
  }
  return false;
}

/** 组装给前端的 /auth/refresh 成功响应（与后端返回结构保持一致） */
function buildRefreshResponse(
  session: AdminSessionSnapshot,
  cookies: Cookie[],
): string {
  const csrfToken =
    cookies.find(
      (cookie) =>
        cookie.name === CSRF_COOKIE ||
        cookie.name === `__Host-${CSRF_COOKIE}`,
    )?.value ?? "";
  return JSON.stringify({
    code: 0,
    message: "ok",
    data: {
      accessToken: session.accessToken,
      refreshToken: "",
      csrfToken,
      mustChangePassword: false,
    },
  });
}

/** 处理浏览器 `/api/auth/refresh` 请求 */
async function handleRefreshRoute(
  context: BrowserContext,
  route: Route,
): Promise<void> {
  const cookieHeader = route.request().headers()["cookie"];
  if (!carriesSharedRefreshToken(cookieHeader)) {
    // 其他用户的会话（显式 loginAs 切换用户）或已清空的会话：走真实后端
    try {
      await route.continue();
    } catch {
      // 页面/上下文可能在请求进行中关闭
    }
    return;
  }

  try {
    const session = await getAdminSession();
    // 把上下文里的 Cookie 同步到共享会话的最新值（防止旧 refresh token 残留）
    await context.addCookies(session.cookies);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: buildRefreshResponse(session, session.cookies),
    });
  } catch (error) {
    // 不能把旧 refresh token 透传给后端：可能触发复用检测并吊销共享会话
    try {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          code: 500,
          message: `[e2e admin-session] 获取管理员共享会话失败: ${
            error instanceof Error ? error.message : String(error)
          }`,
          data: null,
        }),
      });
    } catch {
      // 页面/上下文已关闭，忽略
    }
  }
}

/**
 * 为浏览器上下文安装管理员刷新拦截（幂等）
 *
 * 携带共享 refresh token 的 `/api/auth/refresh` 由共享会话直接应答，
 * 不再让浏览器自行轮换 Refresh Token；其他会话透传给真实后端。
 * 用例后续注册的 page.route 优先级更高，仍可覆盖该拦截。
 */
export async function installAdminRefreshRoute(
  context: BrowserContext,
): Promise<void> {
  if (routedContexts.has(context)) return;
  routedContexts.add(context);
  await context.route("**/api/auth/refresh", (route) =>
    handleRefreshRoute(context, route),
  );
}

/**
 * 把共享会话同步到浏览器上下文：写入 Cookie 并安装刷新拦截
 *
 * 供 `loginAs` / `loginViaApi` 的默认管理员分支使用，确保上下文里的
 * 管理员会话始终指向同一份共享会话。
 */
export async function syncAdminSessionToContext(
  context: BrowserContext,
): Promise<string> {
  await installAdminRefreshRoute(context);
  const session = await getAdminSession();
  await context.addCookies(session.cookies);
  return session.accessToken;
}

/**
 * 释放共享会话的 APIRequestContext（worker 结束时由 fixture 调用）
 *
 * 同时清空进程内状态：下次使用会重新登录当前进程自己的管理员会话。
 */
export function disposeAdminSession(): Promise<void> {
  return runExclusive(async () => {
    const api = apiContext;
    apiContext = null;
    cachedAccessToken = null;
    knownRefreshTokens.clear();
    if (api) {
      await api.dispose();
    }
  });
}
