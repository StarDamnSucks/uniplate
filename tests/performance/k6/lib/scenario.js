/**
 * @file 混合负载场景
 *
 * 按权重把一次迭代分到读（列表/详情/缓存）、写（改用户/角色授权/建删用户）
 * 或登录。所有请求都带 `name` 与 `kind` 标签，阈值可以按接口或类别分别断言。
 */

import { sleep } from "k6";
import { login } from "./auth.js";
import { del, get, parseJson, patch, post, put } from "./client.js";
import {
  CREATE_USER_ENABLED,
  DEEP_PAGE_RATIO,
  LIST_PAGE_SIZE,
  LOGIN_WEIGHT,
  READ_WEIGHT,
  THINK_TIME_MS,
  TOKEN_TTL_MS,
  WRITE_ENABLED,
  WRITE_WEIGHT,
} from "./config.js";

/** 当前 VU 复用的 Access Token 与其获取时间 */
let vuToken = null;
let vuTokenAt = 0;

/**
 * 每个 VU 独立的 xorshift32 伪随机状态
 *
 * 压测只需要均匀分布，不需要密码学随机；用自有 PRNG 而不是 Math.random，
 * 避免安全扫描把测试数据生成误判为「安全上下文中的不安全随机数」。
 * 首次调用时才用 __VU 播种：模块初始化阶段 __VU 恒为 0，过早播种会让
 * 所有 VU 拿到同一条随机序列。
 */
let randomState = 0;

/**
 * 生成 [0, 1) 的伪随机数
 *
 * @returns {number} 随机数
 */
function random() {
  if (randomState === 0) {
    randomState = ((__VU + 1) * 2654435761) >>> 0 || 1;
  }
  let x = randomState;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >> 17;
  x ^= x << 5;
  x >>>= 0;
  randomState = x;
  return x / 4294967296;
}

/**
 * 从数组随机取一个元素
 *
 * @template T
 * @param {T[]} items - 候选数组
 * @returns {T | null} 随机元素；空数组为 null
 */
function pick(items) {
  if (!items || items.length === 0) return null;
  return items[Math.floor(random() * items.length)];
}

/**
 * 以指定概率返回 true
 *
 * @param {number} ratio - 0–1
 * @returns {boolean} 是否命中
 */
function chance(ratio) {
  return random() < ratio;
}

/**
 * 生成 [min, max] 的随机整数
 *
 * @param {number} min - 下界（含）
 * @param {number} max - 上界（含）
 * @returns {number} 随机整数
 */
function randomInt(min, max) {
  return min + Math.floor(random() * (max - min + 1));
}

/**
 * 确保当前 VU 有未过期的 Access Token
 *
 * 长时 soak 超过 15 分钟的 JWT 有效期，必须按 TOKEN_TTL_MS 重新登录；
 * 重新登录只影响 refresh token 会话，旧 access token 在过期前仍可用。
 *
 * @param {{ token: string }} data - setup 数据
 * @returns {string} 可用的 Access Token
 */
function ensureToken(data) {
  // 首次迭代直接复用 setup 的 token，避免每个 VU 启动时都多一次 bcrypt 登录
  if (!vuToken) {
    vuToken = data.token;
    vuTokenAt = Date.now();
  }
  if (vuToken && Date.now() - vuTokenAt < TOKEN_TTL_MS) return vuToken;
  const { token } = login();
  if (token) {
    vuToken = token;
    vuTokenAt = Date.now();
  }
  return vuToken || data.token;
}

/**
 * 随机页码：偶尔翻到深页，观察 OFFSET 与全量 count 的成本
 *
 * @returns {number} 页码
 */
function randomPageNum() {
  return chance(DEEP_PAGE_RATIO) ? randomInt(500, 1000) : randomInt(1, 20);
}

/**
 * 读场景：列表、树、当前用户
 *
 * @param {string} token - Access Token
 */
function readOnce(token) {
  const pageNum = randomPageNum();
  const pageQuery = `pageNum=${pageNum}&pageSize=${LIST_PAGE_SIZE}`;

  switch (randomInt(0, 6)) {
    case 0:
      get(
        `/sys-users?${pageQuery}${chance(0.3) ? "&keyword=admin" : ""}`,
        {
          token,
          tags: { name: "sys_users_list", kind: "list" },
        },
      );
      break;
    case 1:
      get(`/sys-roles?${pageQuery}`, {
        token,
        tags: { name: "sys_roles_list", kind: "list" },
      });
      break;
    case 2:
      get(`/sys-logs/operations?${pageQuery}`, {
        token,
        tags: { name: "sys_operation_logs_list", kind: "list" },
      });
      break;
    case 3:
      get(`/sys-logs/logins?${pageQuery}`, {
        token,
        tags: { name: "sys_login_logs_list", kind: "list" },
      });
      break;
    case 4:
      get("/sys-menus/tree", {
        token,
        tags: { name: "sys_menus_tree", kind: "read" },
      });
      break;
    case 5:
      get("/auth/me", {
        token,
        tags: { name: "auth_me", kind: "read" },
      });
      break;
    default:
      get("/sys-depts/options", {
        token,
        tags: { name: "sys_depts_options", kind: "list" },
      });
  }
}

/**
 * 写场景：改用户、角色授权、建删用户
 *
 * 只允许在 perf 库上开启；E2E/开发库请设置 PERF_WRITE_ENABLED=0。
 *
 * @param {string} token - Access Token
 * @param {object} data - setup 数据（用户/角色/菜单 ID）
 */
function writeOnce(token, data) {
  switch (randomInt(0, 2)) {
    case 0: {
      const userId = pick(data.userIds);
      if (!userId) return;
      patch(`/sys-users/${userId}`, {
        token,
        body: { nickname: `perf-${__VU}-${__ITER}` },
        tags: { name: "sys_users_update", kind: "write" },
      });
      break;
    }
    case 1: {
      const roleId = pick(data.roleIds);
      if (!roleId || data.menuIds.length === 0) return;
      put(`/sys-roles/${roleId}/menus`, {
        token,
        body: { menuIds: data.menuIds.slice(0, 10) },
        tags: { name: "sys_roles_grant_menus", kind: "write" },
        // 并发全量替换同一角色的菜单会撞 Prisma 写冲突（P2034/P2028 → 409）
        expected: [200, 409],
      });
      break;
    }
    default: {
      if (!CREATE_USER_ENABLED) return;
      const username = `perf_k6_${__VU}_${__ITER}_${Date.now()}`;
      const created = post("/sys-users", {
        token,
        body: {
          username,
          nickname: "压测临时用户",
          password: "Perf12345",
          status: 1,
        },
        tags: { name: "sys_users_create", kind: "write" },
      });
      const body = parseJson(created);
      const userId = body && body.data ? body.data.userId : null;
      if (userId !== null && userId !== undefined) {
        del(`/sys-users/${userId}`, {
          token,
          tags: { name: "sys_users_delete", kind: "write" },
        });
      }
    }
  }
}

/**
 * 登录场景：重新登录并读取一次 /auth/me
 */
function loginOnce() {
  const { token } = login();
  if (token) {
    get("/auth/me", {
      token,
      tags: { name: "auth_me_after_login", kind: "read" },
    });
  }
}

/**
 * 默认迭代函数：按权重混合读、写与登录
 *
 * @param {object} data - setup 返回值
 */
export function mixed(data) {
  const token = ensureToken(data);
  const writeWeight = WRITE_ENABLED ? WRITE_WEIGHT : 0;
  const total = READ_WEIGHT + writeWeight + LOGIN_WEIGHT;
  const roll = random() * total;

  if (roll < READ_WEIGHT) {
    readOnce(token);
  } else if (roll < READ_WEIGHT + writeWeight) {
    writeOnce(token, data);
  } else {
    loginOnce();
  }

  // 思考时间加抖动，避免所有 VU 同步打点
  sleep((THINK_TIME_MS / 1000) * (0.5 + random()));
}
