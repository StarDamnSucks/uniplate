import { describe, expect, it } from "vitest";
import { validateEnv } from "@/config/env";

const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://app:dev-pass-9f3k@localhost:5432/uniplate",
  JWT_SECRET: "test-secret-key",
};

/** 通过长度/黑名单/熵校验的生产密钥 */
const strongSecret = "aB3!dE6@gH9#jK2$mN5%pQ8&rS1*tU4(vW7";

describe("validateEnv", () => {
  it("缺少 NODE_ENV 时应拒绝启动", () => {
    const { NODE_ENV: _nodeEnv, ...withoutNodeEnv } = base;
    expect(() => validateEnv(withoutNodeEnv)).toThrow(/NODE_ENV/);
  });

  it("缺少 JWT_SECRET 时抛错", () => {
    expect(() => validateEnv({ ...base, JWT_SECRET: "" })).toThrow(
      /JWT_SECRET/,
    );
  });

  it("拒绝 dev-secret", () => {
    expect(() => validateEnv({ ...base, JWT_SECRET: "dev-secret" })).toThrow(
      /dev-secret/,
    );
  });

  it("生产环境拒绝短于 32 字符的 JWT_SECRET", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: "short-secret",
      }),
    ).toThrow(/32/);
  });

  it("生产环境接受 32 字符及以上的 JWT_SECRET", () => {
    const env = validateEnv({
      ...base,
      NODE_ENV: "production",
      JWT_SECRET: strongSecret,
      CORS_ORIGIN: "https://admin.example.com",
      REDIS_URL: "redis://redis:6379",
    });

    expect(env.JWT_SECRET).toBe(strongSecret);
  });

  it("staging 不是独立 NODE_ENV 枚举，按 production 校验并允许显式开启 Swagger", () => {
    // 方案 A：staging = NODE_ENV=production + SWAGGER_ENABLED=true
    expect(() => validateEnv({ ...base, NODE_ENV: "staging" })).toThrow(
      /NODE_ENV/,
    );

    const staging = validateEnv({
      ...base,
      NODE_ENV: "production",
      JWT_SECRET: strongSecret,
      CORS_ORIGIN: "https://staging-admin.example.com",
      REDIS_URL: "redis://redis:6379",
      SWAGGER_ENABLED: "true",
    });
    expect(staging.NODE_ENV).toBe("production");
    expect(staging.SWAGGER_ENABLED).toBe("true");

    // 开启 Swagger 时仍保留生产校验集合：弱密钥/回环 CORS 不会因 staging 放行
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: "short-secret",
        CORS_ORIGIN: "https://staging-admin.example.com",
        REDIS_URL: "redis://redis:6379",
        SWAGGER_ENABLED: "true",
      }),
    ).toThrow(/32/);
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        CORS_ORIGIN: "http://localhost:8081",
        REDIS_URL: "redis://redis:6379",
        SWAGGER_ENABLED: "true",
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("接受合法的 OpenTelemetry 端点并透传", () => {
    const env = validateEnv({
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      OTEL_SERVICE_NAME: "admin-api-staging",
    });
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("http://collector:4318");
    expect(env.OTEL_SERVICE_NAME).toBe("admin-api-staging");
  });

  it("拒绝非法的 OpenTelemetry 端点，空值视为关闭", () => {
    expect(() =>
      validateEnv({
        ...base,
        OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://collector",
      }),
    ).toThrow(/OTEL_EXPORTER_OTLP_ENDPOINT/);
    const disabled = validateEnv({
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
    });
    expect(disabled.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
  });

  it("任何环境都拒绝带 credentials 的 CORS 通配符", () => {
    expect(() =>
      validateEnv({
        ...base,
        CORS_ORIGIN: "*",
      }),
    ).toThrow(/CORS_ORIGIN/);

    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        CORS_ORIGIN: "https://admin.example.com,*",
        REDIS_URL: "redis://redis:6379",
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("提供默认端口和前端 CORS 源", () => {
    const env = validateEnv(base);

    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGIN).toBe("http://localhost:8081");
  });

  it("生产环境拒绝只含回环地址的 CORS_ORIGIN", () => {
    // 登录/刷新要求 Origin 命中 CORS_ORIGIN（同源也要求命中或回环），
    // 生产环境只配 localhost 会让真实域名一律 403，必须启动即失败。
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        CORS_ORIGIN: "http://localhost,http://127.0.0.1:8081",
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("生产环境接受真实域名的 CORS_ORIGIN", () => {
    const env = validateEnv({
      ...base,
      NODE_ENV: "production",
      JWT_SECRET: strongSecret,
      CORS_ORIGIN: "https://admin.example.com",
      REDIS_URL: "redis://redis:6379",
    });

    expect(env.CORS_ORIGIN).toBe("https://admin.example.com");
  });

  it("解析日志保留天数", () => {
    expect(
      validateEnv({ ...base, LOG_RETENTION_DAYS: "90" }).LOG_RETENTION_DAYS,
    ).toBe(90);
  });

  it("拒绝非法的日志保留天数", () => {
    expect(() => validateEnv({ ...base, LOG_RETENTION_DAYS: "-1" })).toThrow(
      /LOG_RETENTION_DAYS/,
    );
  });

  it("解析归档表保留天数", () => {
    expect(
      validateEnv({
        ...base,
        LOG_ARCHIVE_RETENTION_DAYS: "365",
      }).LOG_ARCHIVE_RETENTION_DAYS,
    ).toBe(365);
    expect(
      validateEnv({ ...base, LOG_ARCHIVE_RETENTION_DAYS: "" })
        .LOG_ARCHIVE_RETENTION_DAYS,
    ).toBeUndefined();
  });

  it("拒绝非法的归档表保留天数", () => {
    expect(() =>
      validateEnv({ ...base, LOG_ARCHIVE_RETENTION_DAYS: "-1" }),
    ).toThrow(/LOG_ARCHIVE_RETENTION_DAYS/);
  });

  it("解析日志归档批大小与最大批次", () => {
    const env = validateEnv({
      ...base,
      LOG_ARCHIVE_BATCH_SIZE: "2000",
      LOG_ARCHIVE_MAX_BATCHES: "50",
    });
    expect(env.LOG_ARCHIVE_BATCH_SIZE).toBe(2000);
    expect(env.LOG_ARCHIVE_MAX_BATCHES).toBe(50);
  });

  it("拒绝非法的归档批大小", () => {
    expect(() => validateEnv({ ...base, LOG_ARCHIVE_BATCH_SIZE: "0" })).toThrow(
      /LOG_ARCHIVE_BATCH_SIZE/,
    );
    expect(() =>
      validateEnv({ ...base, LOG_ARCHIVE_MAX_BATCHES: "1001" }),
    ).toThrow(/LOG_ARCHIVE_MAX_BATCHES/);
  });

  it("解析日志保留时区并拒绝非法时区", () => {
    expect(
      validateEnv({ ...base, LOG_RETENTION_TIMEZONE: "UTC" })
        .LOG_RETENTION_TIMEZONE,
    ).toBe("UTC");
    expect(
      validateEnv({ ...base, LOG_RETENTION_TIMEZONE: "" })
        .LOG_RETENTION_TIMEZONE,
    ).toBeUndefined();
    expect(() =>
      validateEnv({ ...base, LOG_RETENTION_TIMEZONE: "Mars/Olympus" }),
    ).toThrow(/LOG_RETENTION_TIMEZONE/);
  });

  it("生产环境启用指标但缺少 Token 应拒绝", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        METRICS_ENABLED: "true",
      }),
    ).toThrow(/METRICS_TOKEN/);
  });

  it("非生产环境启用指标同样要求 Token（避免 /metrics 匿名暴露）", () => {
    expect(() =>
      validateEnv({ ...base, METRICS_ENABLED: "true" }),
    ).toThrow(/METRICS_TOKEN/);
  });

  it("生产环境不能静默回退默认 REDIS_URL", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        CORS_ORIGIN: "https://admin.example.com",
      }),
    ).toThrow(/REDIS_URL/);

    // 显式配置后应通过
    expect(
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        CORS_ORIGIN: "https://admin.example.com",
        REDIS_URL: "redis://redis:6379",
      }).REDIS_URL,
    ).toBe("redis://redis:6379");
  });

  it("拒绝非法的布尔开关", () => {
    expect(() => validateEnv({ ...base, THROTTLE_ENABLED: "yes" })).toThrow(
      /THROTTLE_ENABLED/,
    );
    expect(() => validateEnv({ ...base, SWAGGER_ENABLED: "1" })).toThrow(
      /SWAGGER_ENABLED/,
    );
  });

  it("拒绝非法端口", () => {
    expect(() => validateEnv({ ...base, PORT: "abc" })).toThrow(/PORT/);
  });

  it("未设置连接池变量时保持未定义（由 PrismaService 回退默认值）", () => {
    const env = validateEnv(base);

    expect(env.DB_CONNECTION_LIMIT).toBeUndefined();
    expect(env.DB_POOL_TIMEOUT).toBeUndefined();
  });

  it("解析连接池大小与等待超时", () => {
    const env = validateEnv({
      ...base,
      DB_CONNECTION_LIMIT: "50",
      DB_POOL_TIMEOUT: "5",
    });

    expect(env.DB_CONNECTION_LIMIT).toBe(50);
    expect(env.DB_POOL_TIMEOUT).toBe(5);
  });

  it("空字符串连接池变量按未设置处理", () => {
    const env = validateEnv({
      ...base,
      DB_CONNECTION_LIMIT: "",
      DB_POOL_TIMEOUT: "",
    });

    expect(env.DB_CONNECTION_LIMIT).toBeUndefined();
    expect(env.DB_POOL_TIMEOUT).toBeUndefined();
  });

  it("拒绝非法的连接池大小与等待超时", () => {
    for (const value of ["0", "-1", "abc", "1.5", "1001"]) {
      expect(() =>
        validateEnv({ ...base, DB_CONNECTION_LIMIT: value }),
      ).toThrow(/DB_CONNECTION_LIMIT/);
    }
    for (const value of ["0", "-1", "abc", "1.5", "601"]) {
      expect(() => validateEnv({ ...base, DB_POOL_TIMEOUT: value })).toThrow(
        /DB_POOL_TIMEOUT/,
      );
    }
  });

  it("TRUST_PROXY=false 应映射为 0，避免 Express 启动崩溃", () => {
    expect(validateEnv({ ...base, TRUST_PROXY: "false" }).TRUST_PROXY).toBe(
      "0",
    );
  });

  it("TRUST_PROXY 应接受 true、跳数、命名预设与 IP/CIDR 列表", () => {
    expect(validateEnv({ ...base, TRUST_PROXY: "true" }).TRUST_PROXY).toBe(
      "true",
    );
    expect(validateEnv({ ...base, TRUST_PROXY: "2" }).TRUST_PROXY).toBe("2");
    expect(validateEnv({ ...base, TRUST_PROXY: "loopback" }).TRUST_PROXY).toBe(
      "loopback",
    );
    expect(
      validateEnv({
        ...base,
        TRUST_PROXY: "127.0.0.1,10.0.0.0/8",
      }).TRUST_PROXY,
    ).toBe("127.0.0.1,10.0.0.0/8");
  });

  it("生产环境拒绝 TRUST_PROXY=true", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        TRUST_PROXY: "true",
      }),
    ).toThrow(/TRUST_PROXY/);
  });

  it("启用 ADMIN_IP_ALLOWLIST 时拒绝 TRUST_PROXY=true", () => {
    expect(() =>
      validateEnv({
        ...base,
        TRUST_PROXY: "true",
        ADMIN_IP_ALLOWLIST: "10.0.0.0/8",
      }),
    ).toThrow(/TRUST_PROXY/);
  });

  it("启用 ADMIN_IP_ALLOWLIST 时允许 TRUST_PROXY=false（0 跳无法伪造 XFF）", () => {
    expect(
      validateEnv({
        ...base,
        TRUST_PROXY: "false",
        ADMIN_IP_ALLOWLIST: "10.0.0.0/8",
      }).TRUST_PROXY,
    ).toBe("0");
    // 跳数模式仍必须拒绝：直连客户端可自带 XFF 伪造来源
    expect(() =>
      validateEnv({
        ...base,
        TRUST_PROXY: "2",
        ADMIN_IP_ALLOWLIST: "10.0.0.0/8",
      }),
    ).toThrow(/TRUST_PROXY/);
  });

  it("拒绝非法的 ADMIN_IP_ALLOWLIST 条目", () => {
    expect(() =>
      validateEnv({
        ...base,
        ADMIN_IP_ALLOWLIST: "10.0.0.0/8,not-an-ip",
      }),
    ).toThrow(/ADMIN_IP_ALLOWLIST/);
  });

  it("TRUST_PROXY 非法值应在启动阶段拒绝", () => {
    expect(() => validateEnv({ ...base, TRUST_PROXY: "abc" })).toThrow(
      /TRUST_PROXY/,
    );
    expect(() => validateEnv({ ...base, TRUST_PROXY: "10.0.0.0/99" })).toThrow(
      /TRUST_PROXY/,
    );
  });

  it("空字符串可选环境变量按未设置处理", () => {
    const env = validateEnv({
      ...base,
      TRUST_PROXY: "",
      SWAGGER_ENABLED: "",
      THROTTLE_ENABLED: "",
      METRICS_ENABLED: "",
      METRICS_TOKEN: "",
      ADMIN_IP_ALLOWLIST: "",
      IP_GEO_API_URL: "",
    });

    expect(env.TRUST_PROXY).toBeUndefined();
    expect(env.SWAGGER_ENABLED).toBeUndefined();
    expect(env.THROTTLE_ENABLED).toBeUndefined();
    expect(env.METRICS_ENABLED).toBeUndefined();
    expect(env.METRICS_TOKEN).toBeUndefined();
    expect(env.ADMIN_IP_ALLOWLIST).toBeUndefined();
    expect(env.IP_GEO_API_URL).toBeUndefined();
  });

  it("允许使用逗号分隔的多个 CORS 源", () => {
    const env = validateEnv({
      ...base,
      CORS_ORIGIN: "http://localhost:8081,https://admin.example.com",
    });

    expect(env.CORS_ORIGIN).toBe(
      "http://localhost:8081,https://admin.example.com",
    );
  });

  it("DATABASE_URL 必须是 postgres 连接串", () => {
    expect(() =>
      validateEnv({ ...base, DATABASE_URL: "mysql://app:pass@localhost:3306/db" }),
    ).toThrow(/postgres/);
  });

  it("生产环境拒绝低熵 JWT_SECRET（长度达标但字符单一）", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(32),
        CORS_ORIGIN: "https://admin.example.com",
        REDIS_URL: "redis://redis:6379",
      }),
    ).toThrow(/多样性/);
  });

  it("生产环境拒绝占位数据库口令", () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: "production",
        JWT_SECRET: strongSecret,
        DATABASE_URL: "postgresql://app:changeme@db:5432/uniplate",
        CORS_ORIGIN: "https://admin.example.com",
        REDIS_URL: "redis://redis:6379",
      }),
    ).toThrow(/占位口令/);
  });

  it("SENTRY_DSN 为空按未设置处理，合法 DSN 原样保留", () => {
    expect(validateEnv({ ...base, SENTRY_DSN: "" }).SENTRY_DSN).toBeUndefined();

    const dsn = "https://public-key@errors.example.com/42";
    expect(validateEnv({ ...base, SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
  });

  it("非法 SENTRY_DSN 应在启动阶段拒绝", () => {
    for (const invalid of [
      "not-a-url",
      "ftp://key@errors.example.com/42",
      "https://errors.example.com/42",
      "https://key@errors.example.com/",
    ]) {
      expect(() => validateEnv({ ...base, SENTRY_DSN: invalid })).toThrow(
        /SENTRY_DSN/,
      );
    }
  });

  it("SENTRY_ENVIRONMENT 与 SENTRY_RELEASE 可选，空值按未设置处理", () => {
    const env = validateEnv({
      ...base,
      SENTRY_ENVIRONMENT: "",
      SENTRY_RELEASE: "",
    });
    expect(env.SENTRY_ENVIRONMENT).toBeUndefined();
    expect(env.SENTRY_RELEASE).toBeUndefined();

    const configured = validateEnv({
      ...base,
      SENTRY_ENVIRONMENT: "staging",
      SENTRY_RELEASE: "release-2026-12-20",
    });
    expect(configured.SENTRY_ENVIRONMENT).toBe("staging");
    expect(configured.SENTRY_RELEASE).toBe("release-2026-12-20");
  });
});
