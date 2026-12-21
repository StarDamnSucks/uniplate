/**
 * @file 角色管理模块控制器契约测试
 *
 * 测试角色管理接口：
 * - GET    /sys-roles      获取角色列表
 * - POST   /sys-roles      创建角色
 * - DELETE /sys-roles/:id  删除角色
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysRoleController } from "@/system/role/sys-role.controller";
import {
  SysRoleService,
  type RoleResponseDto,
} from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";
import { expectSwaggerShape } from "../helpers/swagger-contract";

/** 模拟角色服务 */
const mockSysRoleService = {
  list: vi.fn(),
  listOptions: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  getRoleMenus: vi.fn(),
  assignMenus: vi.fn(),
};

/** 测试角色数据 */
const mockRole = {
  roleId: "1",
  roleName: "管理员",
  roleKey: "admin",
  roleSort: 1,
  dataScope: 1,
  status: 1,
  isSystem: true,
  remark: "内置角色",
  creatorId: null,
  createTime: "2026-10-28T00:00:00.000Z",
  updaterId: null,
  updateTime: "2026-10-28T00:00:00.000Z",
  deletedAt: null,
} satisfies RoleResponseDto;

describe("角色管理模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysRoleController],
      providers: [{ provide: SysRoleService, useValue: mockSysRoleService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-roles/options", () => {
    it("获取角色选项应返回启用角色", () => {
      mockSysRoleService.listOptions.mockResolvedValue([
        { roleId: "1", roleName: "管理员", roleKey: "admin" },
      ]);

      return request(app.getHttpServer())
        .get("/sys-roles/options")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toHaveLength(1);
          expectSwaggerShape("RoleOptionDto", res.body.data[0]);
        })
        .then(() => {
          expect(mockSysRoleService.listOptions).toHaveBeenCalledWith(
            expect.objectContaining({ id: "1", isAdmin: true }),
          );
        });
    });
  });

  describe("GET /sys-roles", () => {
    it("获取角色列表应返回分页对象", () => {
      mockSysRoleService.list.mockResolvedValue({
        rows: [mockRole],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-roles")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data.rows)).toBe(true);
          expect(res.body.data.total).toBe(1);
          expect(res.body.data.rows[0].roleName).toBe("管理员");
          expect(Array.isArray(res.body.data)).toBe(false);
          expectSwaggerShape("RoleListResponseDto", res.body.data);
        });
    });

    it("支持分页参数", () => {
      mockSysRoleService.list.mockResolvedValue({
        rows: [mockRole],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-roles?pageNum=2&pageSize=5")
        .expect(200)
        .expect(() => {
          expect(mockSysRoleService.list).toHaveBeenCalledWith(
            expect.objectContaining({ pageNum: 2, pageSize: 5 }),
          );
        });
    });
  });

  describe("POST /sys-roles", () => {
    it("创建角色成功应返回角色对象", () => {
      mockSysRoleService.create.mockResolvedValue(mockRole);

      return request(app.getHttpServer())
        .post("/sys-roles")
        .send({ roleName: "管理员", roleKey: "admin" })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.roleKey).toBe("admin");
          expectSwaggerShape("RoleResponseDto", res.body.data);
        });
    });
  });

  describe("PATCH /sys-roles/:id", () => {
    it("更新角色成功应返回更新后的对象", () => {
      mockSysRoleService.update.mockResolvedValue({
        ...mockRole,
        roleName: "新名称",
      });

      return request(app.getHttpServer())
        .patch("/sys-roles/1")
        .send({ roleName: "新名称" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.roleName).toBe("新名称");
          expectSwaggerShape("RoleResponseDto", res.body.data);
        });
    });
  });

  describe("DELETE /sys-roles/:id", () => {
    it("删除角色成功应返回更新后的对象", () => {
      mockSysRoleService.remove.mockResolvedValue({
        ...mockRole,
        deletedAt: new Date(),
      });

      return request(app.getHttpServer())
        .delete("/sys-roles/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });
  });

  describe("GET /sys-roles/:id/menus", () => {
    it("获取角色菜单应返回菜单ID列表", () => {
      mockSysRoleService.getRoleMenus.mockResolvedValue(["10", "20", "30"]);

      return request(app.getHttpServer())
        .get("/sys-roles/1/menus")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toEqual(["10", "20", "30"]);
        });
    });
  });

  describe("PUT /sys-roles/:id/menus", () => {
    it("分配角色菜单成功应返回结果", () => {
      mockSysRoleService.assignMenus.mockResolvedValue({ success: true });

      return request(app.getHttpServer())
        .put("/sys-roles/1/menus")
        .send({ menuIds: ["10", "20", "30"] })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
        });
    });
  });

  describe("边缘情况", () => {
    it("缺少必填字段应返回 400", () => {
      return request(app.getHttpServer())
        .post("/sys-roles")
        .send({ roleName: "测试角色" })
        .expect(400);
    });

    it("创建角色时多余字段应返回 400（forbidNonWhitelisted）", () => {
      return request(app.getHttpServer())
        .post("/sys-roles")
        .send({
          roleName: "测试角色",
          roleKey: "test",
          extraField: "should-not-exist",
        })
        .expect(400);
    });

  });
});
