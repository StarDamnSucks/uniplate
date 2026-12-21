/**
 * @file 创建接口 Idempotency-Key 集成测试
 *
 * 使用真实 PostgreSQL + Redis 验证：
 * - 四个创建类接口携带同一 key 重放首次成功响应且只落库一条；
 * - 并发重复请求、不同请求体复用 key、非法 key 与无 key 的原有行为；
 * - 完成记录以 24h TTL 保存在 Redis。
 */

import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";

import type { PrismaService, RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

describe("创建接口 Idempotency-Key 集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  const prefix = `itest_idem_${Date.now()}`;
  let seq = 0;
  const uniq = (label: string) => `${prefix}_${label}_${++seq}`;

  const post = (path: string, body: unknown, key?: string) => {
    const req = request(app.getHttpServer()).post(path);
    if (key !== undefined) req.set("Idempotency-Key", key);
    return req.send(body as object);
  };

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma, redis } = getTestServices(app));
  });

  afterAll(async () => {
    const deletedAt = new Date();
    await Promise.all([
      prisma.sysUser.updateMany({
        where: { username: { startsWith: prefix } },
        data: { deletedAt },
      }),
      prisma.sysRole.updateMany({
        where: { roleName: { startsWith: prefix } },
        data: { deletedAt },
      }),
      prisma.sysMenu.updateMany({
        where: { menuName: { startsWith: prefix } },
        data: { deletedAt },
      }),
      prisma.sysDept.updateMany({
        where: { deptName: { startsWith: prefix } },
        data: { deletedAt },
      }),
    ]);
    await app?.close();
  });

  it("POST /sys-users 同一 key 重放首次响应且只落库一条", async () => {
    const username = uniq("user");
    const key = randomUUID();
    const body = {
      username,
      nickname: "幂等测试",
      password: "ValidPass123",
    };

    const first = await post("/sys-users", body, key);
    const second = await post("/sys-users", body, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await expect(
      prisma.sysUser.count({ where: { username } }),
    ).resolves.toBe(1);

    // 完成记录 TTL 为 24h（86400s）
    const client = redis.getClient();
    const keys = await client.keys("idem:*");
    const ttls = await Promise.all(keys.map((item) => client.ttl(item)));
    expect(ttls.some((ttl) => ttl > 86_000 && ttl <= 86_400)).toBe(true);
  });

  it("并发使用同一 key 只落库一条且返回相同响应", async () => {
    const username = uniq("concurrent");
    const key = randomUUID();
    const body = {
      username,
      nickname: "并发幂等",
      password: "ValidPass123",
    };

    const [first, second] = await Promise.all([
      post("/sys-users", body, key),
      post("/sys-users", body, key),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await expect(
      prisma.sysUser.count({ where: { username } }),
    ).resolves.toBe(1);
  });

  it("无 key 时行为不变，重复用户名仍由数据库唯一约束返回 409", async () => {
    const username = uniq("nokey");
    const body = {
      username,
      nickname: "无幂等键",
      password: "ValidPass123",
    };

    const first = await post("/sys-users", body);
    const second = await post("/sys-users", body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    await expect(
      prisma.sysUser.count({ where: { username } }),
    ).resolves.toBe(1);
  });

  it("同一 key 用于不同请求体返回 409 且不创建第二条", async () => {
    const key = randomUUID();
    const firstUsername = uniq("body_a");
    const secondUsername = uniq("body_b");

    const first = await post(
      "/sys-users",
      {
        username: firstUsername,
        nickname: "首个请求",
        password: "ValidPass123",
      },
      key,
    );
    const second = await post(
      "/sys-users",
      {
        username: secondUsername,
        nickname: "不同请求",
        password: "ValidPass123",
      },
      key,
    );

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(second.body.code).not.toBe(0);
    await expect(
      prisma.sysUser.count({ where: { username: firstUsername } }),
    ).resolves.toBe(1);
    await expect(
      prisma.sysUser.count({ where: { username: secondUsername } }),
    ).resolves.toBe(0);
  });

  it("非法 Idempotency-Key 返回 400 且不落库", async () => {
    const username = uniq("invalid");
    const response = await post(
      "/sys-users",
      { username, nickname: "非法键", password: "ValidPass123" },
      "invalid key with space",
    );

    expect(response.status).toBe(400);
    await expect(
      prisma.sysUser.count({ where: { username } }),
    ).resolves.toBe(0);
  });

  it("首次请求校验失败后释放占位，同一 key 修正请求可成功创建", async () => {
    const username = uniq("retry");
    const key = randomUUID();

    const invalid = await post(
      "/sys-users",
      { username, nickname: "缺少密码" },
      key,
    );
    expect(invalid.status).toBe(400);

    const valid = await post(
      "/sys-users",
      { username, nickname: "修正后", password: "ValidPass123" },
      key,
    );
    expect(valid.status).toBe(201);
    await expect(
      prisma.sysUser.count({ where: { username } }),
    ).resolves.toBe(1);
  });

  it("POST /sys-menus 同一 key 重放且只创建一条", async () => {
    const menuName = uniq("menu");
    const key = randomUUID();
    const body = {
      menuName,
      menuType: 1,
      orderNum: 1,
      parentId: "0",
      path: `/${uniq("menu_path")}`,
      permission: "itest:menu:idem",
      status: 1,
    };

    const first = await post("/sys-menus", body, key);
    const second = await post("/sys-menus", body, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await expect(
      prisma.sysMenu.count({ where: { menuName } }),
    ).resolves.toBe(1);
  });

  it("POST /sys-roles 同一 key 重放且只创建一条", async () => {
    const roleName = uniq("role");
    const key = randomUUID();
    const body = {
      roleName,
      roleKey: uniq("rk"),
      roleSort: 1,
      status: 1,
    };

    const first = await post("/sys-roles", body, key);
    const second = await post("/sys-roles", body, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await expect(
      prisma.sysRole.count({ where: { roleName } }),
    ).resolves.toBe(1);
  });

  it("POST /sys-depts 同一 key 重放且只创建一条", async () => {
    const deptName = uniq("dept");
    const key = randomUUID();
    const body = {
      deptName,
      parentId: "0",
      orderNum: 1,
      status: 1,
    };

    const first = await post("/sys-depts", body, key);
    const second = await post("/sys-depts", body, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await expect(
      prisma.sysDept.count({ where: { deptName } }),
    ).resolves.toBe(1);
  });
});
