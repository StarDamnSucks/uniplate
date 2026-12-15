/**
 * @file 用户管理模块控制器契约测试
 *
 * 测试用户管理接口：
 * - GET    /sys-users      获取用户列表
 * - POST   /sys-users      创建用户
 * - PATCH  /sys-users/:id  更新用户
 * - DELETE /sys-users/:id  删除用户
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysUserController } from "@/system/user/sys-user.controller";
import { SysUserService } from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";

/** 模拟用户服务 */
const mockSysUserService = {
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  resetPassword: vi.fn(),
  remove: vi.fn(),
  batchRemove: vi.fn(),
  batchUpdateStatus: vi.fn(),
};

/** 测试用户数据 */
const mockUser = {
  userId: 1,
  username: "testuser",
  nickname: "测试用户",
  email: "test@example.com",
  phoneNumber: "13800138000",
  status: 1,
  createTime: new Date().toISOString(),
};

describe("用户管理模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysUserController],
      providers: [{ provide: SysUserService, useValue: mockSysUserService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-users", () => {
    it("获取用户列表应返回分页对象", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data.rows)).toBe(true);
          expect(res.body.data.total).toBe(1);
          expect(res.body.data.pageNum).toBe(1);
          expect(res.body.data.pageSize).toBe(10);
          expect(res.body.data.rows[0].username).toBe("testuser");
          expect(Array.isArray(res.body.data)).toBe(false);
        });
    });

    it("支持按用户名筛选", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?username=test")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(mockSysUserService.list).toHaveBeenCalledWith(
            expect.objectContaining({ username: "test" }),
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });

    it("支持按状态筛选", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?status=1")
        .expect(200)
        .expect(() => {
          expect(mockSysUserService.list).toHaveBeenCalledWith(
            expect.objectContaining({ status: 1 }),
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });

    it("空串状态参数应按未传处理，而不是静默筛选停用", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?status=")
        .expect(200)
        .expect(() => {
          const [query] = mockSysUserService.list.mock.calls[0] as [
            Record<string, unknown>,
          ];
          expect(query.status).toBeUndefined();
        });
    });

    it("status=0 应保留为明确的停用筛选", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [],
        total: 0,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?status=0")
        .expect(200)
        .expect(() => {
          expect(mockSysUserService.list).toHaveBeenCalledWith(
            expect.objectContaining({ status: 0 }),
            expect.anything(),
          );
        });
    });

    it("空串分页参数不应返回 400", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?pageNum=&pageSize=")
        .expect(200)
        .expect(() => {
          const [query] = mockSysUserService.list.mock.calls[0] as [
            Record<string, unknown>,
          ];
          expect(query.pageNum).toBeUndefined();
          expect(query.pageSize).toBeUndefined();
        });
    });

    it("支持分页参数", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUser],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-users?pageNum=2&pageSize=5")
        .expect(200)
        .expect(() => {
          expect(mockSysUserService.list).toHaveBeenCalledWith(
            expect.objectContaining({ pageNum: 2, pageSize: 5 }),
            expect.anything(),
          );
        });
    });
  });

  describe("POST /sys-users", () => {
    it("创建用户成功应返回用户对象", () => {
      mockSysUserService.create.mockResolvedValue(mockUser);

      return request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "testuser",
          nickname: "测试用户",
          password: "test1234",
          email: "test@example.com",
        })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.username).toBe("testuser");
        });
    });

    it("缺少必填字段应返回 400", () => {
      return request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: "testuser" })
        .expect(400);
    });

    it("密码少于 6 位应返回 400", () => {
      return request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: "testuser", nickname: "测试", password: "123" })
        .expect(400);
    });
  });

  describe("PATCH /sys-users/:id", () => {
    it("更新用户成功应返回更新后的对象", () => {
      const updated = { ...mockUser, nickname: "新昵称" };
      mockSysUserService.update.mockResolvedValue(updated);

      return request(app.getHttpServer())
        .patch("/sys-users/1")
        .send({ nickname: "新昵称" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.nickname).toBe("新昵称");
        });
    });
  });

  describe("PATCH /sys-users/:id/password", () => {
    it("重置密码成功应返回成功标记", () => {
      mockSysUserService.resetPassword.mockResolvedValue({ success: true });

      return request(app.getHttpServer())
        .patch("/sys-users/2/password")
        .send({ password: "Newpass123" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
          expect(mockSysUserService.resetPassword).toHaveBeenCalledWith(
            BigInt(2),
            { password: "Newpass123" },
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });

    it("弱密码应返回 400", () => {
      return request(app.getHttpServer())
        .patch("/sys-users/2/password")
        .send({ password: "123456" })
        .expect(400);
    });

    it("更新接口不再接受密码字段", () => {
      return request(app.getHttpServer())
        .patch("/sys-users/2")
        .send({ password: "Newpass123" })
        .expect(400);
    });
  });

  describe("DELETE /sys-users/:id", () => {
    it("删除用户成功应返回更新后的对象", () => {
      mockSysUserService.remove.mockResolvedValue({
        ...mockUser,
        deletedAt: new Date(),
      });

      return request(app.getHttpServer())
        .delete("/sys-users/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });
  });

  describe("PATCH /sys-users/batch/status", () => {
    it("批量停用成功应返回数量", () => {
      mockSysUserService.batchUpdateStatus.mockResolvedValue({ count: 2 });

      return request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: ["2", "3"], status: 0 })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.count).toBe(2);
          expect(mockSysUserService.batchUpdateStatus).toHaveBeenCalledWith(
            { ids: ["2", "3"], status: 0 },
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });

    it("空的 ID 列表应返回 400", () => {
      return request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: [], status: 0 })
        .expect(400);
    });

    it("非法状态值应返回 400", () => {
      return request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: ["2"], status: 2 })
        .expect(400);
    });
  });

  describe("DELETE /sys-users/batch", () => {
    it("批量删除成功应返回数量", () => {
      mockSysUserService.batchRemove.mockResolvedValue({ count: 2 });

      return request(app.getHttpServer())
        .delete("/sys-users/batch")
        .send({ ids: ["2", "3"] })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.count).toBe(2);
          expect(mockSysUserService.batchRemove).toHaveBeenCalledWith(
            { ids: ["2", "3"] },
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });

    it("空的 ID 列表应返回 400", () => {
      return request(app.getHttpServer())
        .delete("/sys-users/batch")
        .send({ ids: [] })
        .expect(400);
    });
  });

  describe("边缘情况", () => {
    it("创建用户时多余字段应返回 400（forbidNonWhitelisted）", () => {
      return request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "testuser",
          nickname: "测试",
          password: "123456",
          extraField: "should-not-exist",
        })
        .expect(400);
    });
  });
});
