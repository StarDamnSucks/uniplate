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
import {
  SysUserService,
  type UserDetailResponseDto,
  type UserListItemResponseDto,
} from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";
import { expectSwaggerShape } from "../helpers/swagger-contract";

/** 模拟用户服务 */
const mockSysUserService = {
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  resetPassword: vi.fn(),
  remove: vi.fn(),
  batchRemove: vi.fn(),
  batchUpdateStatus: vi.fn(),
  revealSensitiveFields: vi.fn(),
};

/** 测试用户数据（HTTP 响应形态：bigint/Date 已序列化为字符串） */
const mockUserBase = {
  userId: "1",
  username: "testuser",
  nickname: "测试用户",
  email: "test@example.com",
  phoneNumber: "13800138000",
  avatar: null,
  status: 1,
  isAdmin: false,
  deptId: "10",
  loginIp: null,
  loginDate: null,
  createTime: "2026-10-28T00:00:00.000Z",
  updateTime: "2026-10-28T00:00:00.000Z",
};

/** 详情/创建/更新响应（含 dept） */
const mockUserDetail = {
  ...mockUserBase,
  dept: { deptName: "研发部" },
} satisfies UserDetailResponseDto;

/** 列表响应（不含 dept，含 deptName 与角色信息） */
const mockUserListItem = {
  ...mockUserBase,
  deptName: "研发部",
  roleIds: ["1"],
  roles: [{ roleId: "1", roleName: "管理员" }],
} satisfies UserListItemResponseDto;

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
        rows: [mockUserListItem],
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
          expectSwaggerShape("UserListResponseDto", res.body.data);
        });
    });

    it("支持按用户名筛选", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUserListItem],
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
        rows: [mockUserListItem],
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
        rows: [mockUserListItem],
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
          expect(query["status"]).toBeUndefined();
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
        rows: [mockUserListItem],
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
          expect(query["pageNum"]).toBeUndefined();
          expect(query["pageSize"]).toBeUndefined();
        });
    });

    it("支持分页参数", () => {
      mockSysUserService.list.mockResolvedValue({
        rows: [mockUserListItem],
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
      mockSysUserService.create.mockResolvedValue(mockUserDetail);

      return request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "testuser",
          nickname: "测试用户",
          password: "ValidPass123",
          email: "test@example.com",
        })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.username).toBe("testuser");
          expectSwaggerShape("UserDetailResponseDto", res.body.data);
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
      const updated = { ...mockUserDetail, nickname: "新昵称" };
      mockSysUserService.update.mockResolvedValue(updated);

      return request(app.getHttpServer())
        .patch("/sys-users/1")
        .send({ nickname: "新昵称" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.nickname).toBe("新昵称");
          expectSwaggerShape("UserDetailResponseDto", res.body.data);
        });
    });

    it("roleIds 显式传 null 应返回 400，而不是 500", () => {
      return request(app.getHttpServer())
        .patch("/sys-users/1")
        .send({ roleIds: null })
        .expect(400)
        .expect(() => {
          expect(mockSysUserService.update).not.toHaveBeenCalled();
        });
    });

    it("roleIds 传空数组仍可清空角色", () => {
      mockSysUserService.update.mockResolvedValue(mockUserDetail);

      return request(app.getHttpServer())
        .patch("/sys-users/1")
        .send({ roleIds: [] })
        .expect(200)
        .expect(() => {
          expect(mockSysUserService.update).toHaveBeenCalledWith(
            BigInt(1),
            expect.objectContaining({ roleIds: [] }),
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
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
        ...mockUserDetail,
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

  describe("GET /sys-users/:id/sensitive", () => {
    it("应返回服务端读取的敏感字段并带上请求上下文", () => {
      mockSysUserService.revealSensitiveFields.mockResolvedValue({
        fields: { email: "test@example.com" },
      });

      return request(app.getHttpServer())
        .get("/sys-users/1/sensitive?field=email")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.fields.email).toBe("test@example.com");
          expect(
            mockSysUserService.revealSensitiveFields,
          ).toHaveBeenCalledWith(
            BigInt(1),
            "email",
            expect.objectContaining({ id: "1", isAdmin: true }),
            expect.objectContaining({ method: "GET" }),
          );
          expectSwaggerShape("SensitiveFieldsResponseDto", res.body.data);
        });
    });

    it("非数字 ID 应返回 400", () => {
      return request(app.getHttpServer())
        .get("/sys-users/not-a-number/sensitive")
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
