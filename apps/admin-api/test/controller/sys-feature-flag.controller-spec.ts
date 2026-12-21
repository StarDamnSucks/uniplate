/**
 * @file 功能开关模块控制器契约测试
 *
 * 覆盖：
 * - GET    /sys-feature-flags/evaluate  当前用户评估
 * - GET    /sys-feature-flags           分页列表
 * - POST   /sys-feature-flags           创建（DTO 校验）
 * - PATCH  /sys-feature-flags/:id       更新（flagKey 不可修改）
 * - DELETE /sys-feature-flags/:id       删除
 */

import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysFeatureFlagController } from "@/system/feature-flag/sys-feature-flag.controller";
import { SysFeatureFlagService } from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";

/** 模拟功能开关服务 */
const mockService = {
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  evaluateForUser: vi.fn(),
  isEnabled: vi.fn(),
};

/** 功能开关响应样本 */
const mockFlag = {
  flagId: "1",
  flagKey: "new-dashboard",
  description: "新版工作台灰度开关",
  enabled: false,
  rolloutPercent: 0,
  targetUserIds: [],
  targetRoleIds: [],
  createTime: "2026-12-21T00:00:00.000Z",
  updateTime: "2026-12-21T00:00:00.000Z",
};

describe("功能开关模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysFeatureFlagController],
      providers: [{ provide: SysFeatureFlagService, useValue: mockService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-feature-flags/evaluate", () => {
    it("按当前登录用户返回开关评估结果", async () => {
      mockService.evaluateForUser.mockResolvedValue({
        "new-dashboard": true,
        "dark-mode": false,
      });

      await request(app.getHttpServer())
        .get("/sys-feature-flags/evaluate")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toEqual({
            "new-dashboard": true,
            "dark-mode": false,
          });
        });

      expect(mockService.evaluateForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: "1", roleIds: ["1"] }),
      );
    });
  });

  describe("GET /sys-feature-flags", () => {
    it("返回分页列表", async () => {
      mockService.list.mockResolvedValue({
        rows: [mockFlag],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      await request(app.getHttpServer())
        .get("/sys-feature-flags?pageNum=1&pageSize=10&flagKey=dash")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.total).toBe(1);
          expect(res.body.data.rows[0].flagKey).toBe("new-dashboard");
        });

      expect(mockService.list).toHaveBeenCalledWith(
        expect.objectContaining({ pageNum: 1, pageSize: 10, flagKey: "dash" }),
      );
    });
  });

  describe("POST /sys-feature-flags", () => {
    it("创建成功后返回 201 与开关对象", async () => {
      mockService.create.mockResolvedValue(mockFlag);

      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ flagKey: "new-dashboard", description: "新版工作台灰度开关" })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.flagKey).toBe("new-dashboard");
          expect(res.body.data.enabled).toBe(false);
        });

      expect(mockService.create).toHaveBeenCalledWith(
        expect.objectContaining({ flagKey: "new-dashboard" }),
      );
    });

    it("非法开关标识返回 400", async () => {
      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ flagKey: "Bad Key" })
        .expect(400);
      expect(mockService.create).not.toHaveBeenCalled();
    });

    it("灰度百分比超出 0-100 返回 400", async () => {
      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ flagKey: "new-dashboard", rolloutPercent: 101 })
        .expect(400);
      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ flagKey: "new-dashboard", rolloutPercent: -1 })
        .expect(400);
      expect(mockService.create).not.toHaveBeenCalled();
    });

    it("白名单元素不是正整数字符串时返回 400", async () => {
      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ flagKey: "new-dashboard", targetUserIds: ["abc"] })
        .expect(400);
      expect(mockService.create).not.toHaveBeenCalled();
    });

    it("缺少开关标识返回 400", async () => {
      await request(app.getHttpServer())
        .post("/sys-feature-flags")
        .send({ description: "缺标识" })
        .expect(400);
      expect(mockService.create).not.toHaveBeenCalled();
    });
  });

  describe("PATCH /sys-feature-flags/:id", () => {
    it("更新成功返回 200，并把字符串 ID 转成 bigint", async () => {
      const updated = { ...mockFlag, enabled: true, rolloutPercent: 10 };
      mockService.update.mockResolvedValue(updated);

      await request(app.getHttpServer())
        .patch("/sys-feature-flags/1")
        .send({ enabled: true, rolloutPercent: 10 })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.enabled).toBe(true);
          expect(res.body.data.rolloutPercent).toBe(10);
        });

      expect(mockService.update).toHaveBeenCalledWith(
        1n,
        expect.objectContaining({ enabled: true, rolloutPercent: 10 }),
      );
    });

    it("不允许在更新时修改开关标识", async () => {
      await request(app.getHttpServer())
        .patch("/sys-feature-flags/1")
        .send({ flagKey: "renamed" })
        .expect(400);
      expect(mockService.update).not.toHaveBeenCalled();
    });

    it("非法 ID 返回 400", async () => {
      await request(app.getHttpServer())
        .patch("/sys-feature-flags/abc")
        .send({ enabled: true })
        .expect(400);
      expect(mockService.update).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /sys-feature-flags/:id", () => {
    it("删除成功返回 success", async () => {
      mockService.remove.mockResolvedValue({ success: true });

      await request(app.getHttpServer())
        .delete("/sys-feature-flags/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toEqual({ success: true });
        });

      expect(mockService.remove).toHaveBeenCalledWith(1n);
    });

    it("非法 ID 返回 400 且不调用服务", async () => {
      await request(app.getHttpServer())
        .delete("/sys-feature-flags/0")
        .expect(400);
      expect(mockService.remove).not.toHaveBeenCalled();
    });
  });
});
