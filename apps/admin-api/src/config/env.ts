/**
 * @file 环境变量集中校验
 *
 * 在应用启动早期使用 zod 校验关键环境变量，避免配置缺失或格式错误
 * 在运行期才暴露。校验失败时抛出包含字段路径和原因的中文错误。
 */

import { isIP } from "node:net";
import { z } from "zod";
import { logEnvSchema } from "@uniplate/server-core";
import { isValidSentryDsn } from "./sentry-dsn";
import { tracingEnvSchema } from "./tracing-env";

/** 将空字符串环境变量视为未设置，兼容 compose 的空默认值 */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

/** Express 支持的 trust proxy 命名预设 */
const TRUST_PROXY_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);

/** 判断单个 IP 或 CIDR 是否合法 */
function isIpOrCidr(value: string): boolean {
  const parts = value.trim().split("/");
  // 只允许 "ip" 或 "ip/prefix" 两种形式，避免 "1.2.3.4/"、"1.2.3.4/8/9"
  // 通过校验后运行期 parseCIDR 抛错导致全站 403。
  if (parts.length > 2) return false;
  const [ip, prefix] = parts;
  if (ip === undefined) return false;
  const version = isIP(ip);
  if (version === 0) return false;
  if (prefix === undefined) return true;
  if (prefix === "" || !/^\d+$/.test(prefix)) return false;
  const prefixNumber = Number(prefix);
  return (
    Number.isInteger(prefixNumber) &&
    prefixNumber >= 0 &&
    prefixNumber <= (version === 6 ? 128 : 32)
  );
}

/**
 * 判断来源是否为本地回环
 *
 * 与 CORS 来源解析的 host 判断保持一致：只认 localhost/127.0.0.1/::1。
 * 生产环境的 CORS_ORIGIN 若只有回环地址，登录/刷新/登出会把真实域名的
 * Origin 判为不可信并直接 403。
 */
function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * 判断 JWT 密钥是否为占位/弱密钥
 *
 * 生产环境只校验长度和 `dev-secret` 不够：示例文件里的
 * `change-me-to-a-long-random-string` 有 33 字符，会被直接放行，
 * 而它是仓库中公开的常量，等于把签名密钥交给攻击者。
 */
const WEAK_SECRET_MARKERS = [
  "change-me",
  "changeme",
  "placeholder",
  "example",
  "your-secret",
  "jwt-secret",
  "secret-key",
  "dev-secret",
  "test-secret",
  "default-secret",
];

function isWeakSecret(value: string): boolean {
  const lower = value.trim().toLowerCase();
  if (lower.length < 32) return true;
  if (/^(secret|password|123456|admin|uniplate)$/.test(lower)) return true;
  return WEAK_SECRET_MARKERS.some((marker) => lower.includes(marker));
}

/**
 * 低熵密钥启发式
 *
 * 长度与黑名单拦不住 `"a".repeat(32)` 这类密钥：再要求字符多样性与
 * 至少两类字符，避免「长度达标但一猜就中」。
 */
function isLowEntropySecret(value: string): boolean {
  const secret = value.trim();
  const unique = new Set(secret).size;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) =>
    pattern.test(secret),
  ).length;
  return unique < 12 || classes < 2;
}

/** 从连接串取口令（解析失败返回空串，交给协议校验报错） */
function databasePassword(url: string): string {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return "";
  }
}

/** 示例/占位口令：生产环境拒绝，避免把 .env.example 直接带上线 */
function isPlaceholderDbPassword(password: string): boolean {
  if (!password) return false;
  const lower = password.toLowerCase();
  if (["password", "secret", "admin", "123456", "postgres"].includes(lower)) {
    return true;
  }
  return /(change-me|changeme|placeholder|your-password|example)/.test(lower);
}

/** Redis 本地默认地址：生产环境不允许静默回退到它 */
const DEFAULT_REDIS_URL = "redis://localhost:6379";

/** TRUST_PROXY：true / false / 跳数 / 命名预设 / IP 或 CIDR 列表 */
const optionalTrustProxy = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value) => (value === "false" ? "0" : value))
    .refine(
      (value) =>
        value === "true" ||
        /^\d+$/.test(value) ||
        TRUST_PROXY_PRESETS.has(value) ||
        value.split(",").every(isIpOrCidr),
      {
        message:
          "TRUST_PROXY 必须为 true/false、代理跳数、命名预设或 IP/CIDR 列表",
      },
    )
    .optional(),
);

const optionalBooleanString = z.preprocess(
  emptyToUndefined,
  z.enum(["true", "false"]).optional(),
);

/** 应用环境变量 schema */
const envSchema = z
  .object({
    /**
     * 运行环境
     *
     * 不提供默认值：生产部署漏设 NODE_ENV 时，JWT 长度、CORS、Secure
     * Cookie、Swagger、限流等生产校验会全部失效，必须在启动阶段失败。
     */
    NODE_ENV: z.enum(["development", "test", "production"]),
    /** HTTP 监听端口 */
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    /** HTTP 请求处理超时（毫秒，默认 30000；0 表示关闭） */
    REQUEST_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(0).max(600000).default(30000),
    ),
    /**
     * Prisma 连接池大小（默认 20；见 PrismaService）
     *
     * 该值会直接拼进数据库连接串，非法值（0、负数、非数字）不会在
     * 启动时失败，而是让连接池异常，因此在启动阶段校验。
     */
    DB_CONNECTION_LIMIT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).optional(),
    ),
    /** Prisma 获取连接的等待超时（秒，默认 10；见 PrismaService） */
    DB_POOL_TIMEOUT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(600).optional(),
    ),
    /** PostgreSQL statement_timeout（毫秒，默认 30000；见 PrismaService） */
    DB_STATEMENT_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1000).max(600000).optional(),
    ),
    /** Prisma 慢查询日志阈值（毫秒，默认 200；0 关闭；见 PrismaService） */
    DB_SLOW_QUERY_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(0).max(600000).optional(),
    ),
    /** 数据库连接串 */
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL 不能为空")
      .refine(
        (value) => /^postgres(ql)?:\/\//.test(value),
        "DATABASE_URL 必须是 postgres:// 或 postgresql:// 连接串",
      ),
    /** JWT 签名密钥 */
    JWT_SECRET: z
      .string()
      .min(1, "JWT_SECRET 不能为空")
      .refine(
        (value) => value !== "dev-secret",
        "JWT_SECRET 不能使用 dev-secret",
      ),
    /** Redis 连接串 */
    REDIS_URL: z.string().min(1).default(DEFAULT_REDIS_URL),
    /** 允许的 CORS 源，支持逗号分隔的多个源 */
    CORS_ORIGIN: z.string().min(1).default("http://localhost:8081"),
    /** 受信代理配置 */
    TRUST_PROXY: optionalTrustProxy,
    /** 显式指定 Cookie Secure（true/false）；留空按协议/NODE_ENV 判断 */
    COOKIE_SECURE: optionalBooleanString,
    /** 是否启用 Swagger */
    SWAGGER_ENABLED: optionalBooleanString,
    /** 是否启用限流 */
    THROTTLE_ENABLED: optionalBooleanString,
    /** 日志保留/归档配置：与业务层共用 server-core 的同一份 schema */
    ...logEnvSchema.shape,
    /** OpenTelemetry 追踪配置（默认关闭；OTEL_EXPORTER_OTLP_ENDPOINT 为空不启用） */
    ...tracingEnvSchema.shape,
    /** 是否启用 Prometheus 指标端点 */
    METRICS_ENABLED: optionalBooleanString,
    /** 指标端点访问令牌（Bearer） */
    METRICS_TOKEN: optionalString,
    /**
     * 错误聚合 DSN（Sentry / 自托管 GlitchTip 兼容）
     *
     * 留空表示关闭；仅 production（staging 也以 production 运行）实际启用。
     */
    SENTRY_DSN: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine(
          isValidSentryDsn,
          "SENTRY_DSN 必须是 Sentry/GlitchTip DSN（如 https://<public-key>@host/<project-id>）",
        )
        .optional(),
    ),
    /** 错误聚合环境名（默认 NODE_ENV；staging 建议显式设为 staging） */
    SENTRY_ENVIRONMENT: optionalString,
    /** 错误聚合 release（建议使用 commit SHA 或镜像版本） */
    SENTRY_RELEASE: optionalString,
    /** 管理员 IP 白名单（逗号分隔，支持 CIDR；为空表示不限制） */
    ADMIN_IP_ALLOWLIST: optionalString,
    /** 登录 IP 归属地查询 API（可选，URL 中用 {ip} 占位；配置后客户端 IP 会发送给该第三方） */
    IP_GEO_API_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
    /** Geo API 熔断：连续失败多少次后打开（默认 5） */
    IP_GEO_CIRCUIT_FAILURES: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).optional(),
    ),
    /** Geo API 熔断冷却时间（毫秒，默认 30000；0 表示立即探测） */
    IP_GEO_CIRCUIT_COOLDOWN_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(0).max(600000).optional(),
    ),
  })
  .superRefine((env, ctx) => {
    // 生产环境强制使用足够强度且非占位的密钥
    if (env.NODE_ENV === "production" && isWeakSecret(env.JWT_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message:
          "生产环境 JWT_SECRET 至少 32 个字符，且不能使用示例/占位值（如 change-me）",
      });
    }
    // 长度与黑名单之外再查熵：`"a".repeat(32)` 这类密钥长度达标但一猜就中
    if (env.NODE_ENV === "production" && isLowEntropySecret(env.JWT_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message:
          "生产环境 JWT_SECRET 字符多样性过低，请使用随机生成的高熵密钥",
      });
    }
    // 连接串只校验非空时，把 .env.example 里的示例口令带上线也能启动
    if (
      env.NODE_ENV === "production" &&
      isPlaceholderDbPassword(databasePassword(env.DATABASE_URL))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "生产环境 DATABASE_URL 不能使用示例/占位口令",
      });
    }
    // 生产环境不能静默回退 localhost：容器/多实例部署会连错 Redis，
    // 缓存、限流、会话与分布式锁全部失效，而启动阶段毫无提示。
    if (env.NODE_ENV === "production" && env.REDIS_URL === DEFAULT_REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["REDIS_URL"],
        message:
          "生产环境必须显式配置 REDIS_URL（不能使用默认 localhost；" +
          "Redis 在本机时请写 redis://127.0.0.1:6379）",
      });
    }
    // Express 的 trust proxy=true 会信任任意跳数，XFF 可被客户端伪造，
    // 从而绕过 IP 白名单/限流并污染审计日志。生产环境只允许明确跳数或 IP/CIDR。
    if (env.NODE_ENV === "production" && env.TRUST_PROXY === "true") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY"],
        message:
          "生产环境 TRUST_PROXY 不能为 true，请使用代理跳数或 IP/CIDR 列表",
      });
    }
    // 启用白名单时，跳数模式会让直连客户端自带 XFF 即可伪造来源 IP；
    // 必须使用明确的 IP/CIDR 列表（或 loopback 等命名预设）。
    // 例外：0 跳（TRUST_PROXY=false）表示完全不信任 XFF，req.ip 就是直连地址，
    // 无法伪造来源，是允许的组合。
    if (
      env.ADMIN_IP_ALLOWLIST &&
      /^\d+$/.test(env.TRUST_PROXY ?? "") &&
      env.TRUST_PROXY !== "0"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY"],
        message:
          "启用 ADMIN_IP_ALLOWLIST 时 TRUST_PROXY 不能使用跳数，请改为 IP/CIDR 列表",
      });
    }
    if (env.TRUST_PROXY === "true" && env.ADMIN_IP_ALLOWLIST) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY"],
        message:
          "启用 ADMIN_IP_ALLOWLIST 时 TRUST_PROXY 不能为 true，避免伪造 XFF 绕过白名单",
      });
    }
    // 非法白名单条目会让 matches() 永远失败，导致全站 403，必须在启动时拒绝
    if (env.ADMIN_IP_ALLOWLIST) {
      const invalid = env.ADMIN_IP_ALLOWLIST.split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .filter((entry) => !isIpOrCidr(entry));
      if (invalid.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ADMIN_IP_ALLOWLIST"],
          message: `ADMIN_IP_ALLOWLIST 包含非法 IP/CIDR: ${invalid.join(", ")}`,
        });
      }
    }
    // 启用指标端点时必须配置访问令牌：/metrics 暴露内部指标，
    // 且服务默认监听所有网卡，非生产环境同样可能被局域网匿名访问。
    if (env.METRICS_ENABLED === "true" && !env.METRICS_TOKEN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["METRICS_TOKEN"],
        message: "启用 METRICS_ENABLED 时必须设置 METRICS_TOKEN",
      });
    }
    // 带 credentials 的 CORS 不能使用通配符：认证依赖 httpOnly Cookie，
    // main.ts 始终开启 credentials，浏览器也不接受 `*` + credentials。
    // 非生产环境同样拒绝，避免用 `*` 时反射任意 Origin。
    if (env.CORS_ORIGIN.split(",").some((origin) => origin.trim() === "*")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGIN"],
        message: "CORS_ORIGIN 不能为 *（认证依赖 credentials，浏览器不接受通配符）",
      });
    }
    // 登录/刷新/登出会把 Origin 与 CORS_ORIGIN 比对（同源也要求命中白名单或回环）。
    // 生产环境若仍保留 localhost 默认值，浏览器访问真实域名时认证接口
    // 一律 403，而启动阶段毫无提示。这里直接 fail-fast，避免「能打开页面但登录不了」。
    if (env.NODE_ENV === "production") {
      const localOnly = env.CORS_ORIGIN.split(",")
        .map((origin) => origin.trim())
        .filter(Boolean)
        .every((origin) => isLoopbackOrigin(origin));
      if (localOnly) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message:
            "生产环境 CORS_ORIGIN 不能只包含 localhost/127.0.0.1：" +
            "登录、刷新与登出会把浏览器 Origin 与其比对，不一致将直接 403。" +
            "请填写对外访问的 scheme+host(+port)",
        });
      }
    }
  });

/** 校验后的环境变量类型 */
export type Env = z.infer<typeof envSchema>;

/**
 * 校验环境变量并返回强类型配置。
 *
 * @param source - 环境变量来源，默认 process.env
 * @returns 校验后的环境变量
 * @throws 缺少必填项或格式非法时抛出错误
 */
export function validateEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const path = issue.path.join(".") || "ENV";
        return `${path}: ${issue.message}`;
      })
      .join("; ");

    throw new Error(`环境变量校验失败: ${details}`);
  }

  return result.data;
}

/**
 * 读取当前进程校验后的环境变量。
 *
 * 不缓存结果：配置在进程生命周期内不会变化，但测试会逐例修改 process.env，
 * 缓存会让断言读到上一例的值。调用点都在请求/任务级别，开销可忽略。
 *
 * @returns 校验后的环境变量
 * @throws 缺少必填项或格式非法时抛出错误
 */
export function getEnv(): Env {
  return validateEnv();
}
