/**
 * @file 操作日志构建基准
 *
 * 运行：pnpm -F @uniplate/server-core bench:operation-log
 *
 * 对比旧链路（全量 maskSensitiveFields + safeStringify）与新链路
 * （buildOperationLogData 预算内脱敏）在 1MB 请求体下的单次构建耗时。
 */

import { bench, describe } from "vitest";
import { buildOperationLogData } from "../operation-log-builder";
import { maskSensitiveFields, safeStringify } from "../mask-sensitive-field";

const base = {
  method: "POST",
  url: "/sys-users",
  startTime: Date.now(),
  businessType: 1,
  module: "用户管理",
  status: 1,
  className: "SysUserController",
  handlerName: "create",
};

/** 构造 1MB 请求体基准：超长字符串（base64 文件上传的典型形状） */
const stringPayload = {
  name: "1MB 长字符串",
  body: { fileName: "report.pdf", file: "A".repeat(1024 * 1024) },
  data: { ok: true, message: "ok" },
};

/** 构造 1MB 请求体基准：长数组 */
const arrayPayload = {
  name: "1MB 长数组",
  body: {
    ids: Array.from(
      { length: 160_000 },
      (_, index) => `id-${index.toString().padStart(6, "0")}`,
    ),
  },
  data: { rows: Array.from({ length: 20_000 }, (_, index) => ({ index })) },
};

/** 构造 1MB 请求体基准：嵌套对象、含敏感字段 */
const nestedPayload = {
  name: "1MB 嵌套对象",
  body: {
    users: Array.from({ length: 12_000 }, (_, index) => ({
      id: index,
      name: `用户${index}`,
      email: `user${index}@example.com`,
      password: "secret-password",
    })),
    total: 12_000,
  },
  data: { ok: true },
};

const payloads = [stringPayload, arrayPayload, nestedPayload];

describe.each(payloads)("操作日志构建：$name", (payload) => {
  bench("旧链路：全量脱敏 + 全量序列化", () => {
    safeStringify(maskSensitiveFields(payload.body));
    safeStringify(maskSensitiveFields(payload.data));
  });

  bench("新链路：预算内脱敏 + 序列化", () => {
    buildOperationLogData({
      ...base,
      body: payload.body,
      data: payload.data,
    });
  });
});
