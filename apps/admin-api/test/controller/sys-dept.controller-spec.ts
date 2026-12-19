/**
 * @file 部门管理模块控制器契约测试
 *
 * 测试部门管理接口：
 * - GET    /sys-depts      获取部门列表（树形结构）
 * - POST   /sys-depts      创建部门
 * - PATCH  /sys-depts/:id  更新部门
 * - DELETE /sys-depts/:id  删除部门
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysDeptController } from "@/system/dept/sys-dept.controller";
import { SysDeptService } from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";

/** 模拟部门服务 */
const mockSysDeptService = {
  list: vi.fn(),
  listOptions: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  revealSensitiveFields: vi.fn(),
};

/** 测试部门数据 */
const mockDept = {
  deptId: 1,
  deptName: "总公司",
  parentId: 0,
  ancestors: "0",
  orderNum: 1,
  leader: "张三",
  phone: "13800138000",
  email: "dept@example.com",
  status: 1,
  children: [],
};

describe("部门管理模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysDeptController],
      providers: [{ provide: SysDeptService, useValue: mockSysDeptService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-depts/options", () => {
    it("获取部门选项应返回轻量树", () => {
      mockSysDeptService.listOptions.mockResolvedValue([
        { deptId: 1, deptName: "总公司", parentId: 0, children: [] },
      ]);

      return request(app.getHttpServer())
        .get("/sys-depts/options")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toHaveLength(1);
        });
    });
  });

  describe("GET /sys-depts", () => {
    it("获取部门列表应返回树形结构", () => {
      mockSysDeptService.list.mockResolvedValue([mockDept]);

      return request(app.getHttpServer())
        .get("/sys-depts")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data)).toBe(true);
          expect(res.body.data[0].deptName).toBe("总公司");
          expect(res.body.data[0]).toHaveProperty("children");
        });
    });
  });

  describe("POST /sys-depts", () => {
    it("创建部门成功应返回部门对象", () => {
      mockSysDeptService.create.mockResolvedValue(mockDept);

      return request(app.getHttpServer())
        .post("/sys-depts")
        .send({ deptName: "总公司" })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.deptName).toBe("总公司");
        });
    });

    it("缺少部门名称应返回 400", () => {
      return request(app.getHttpServer())
        .post("/sys-depts")
        .send({ parentId: "0" })
        .expect(400);
    });
  });

  describe("PATCH /sys-depts/:id", () => {
    it("更新部门成功应返回更新后的对象", () => {
      const updated = { ...mockDept, deptName: "新名称" };
      mockSysDeptService.update.mockResolvedValue(updated);

      return request(app.getHttpServer())
        .patch("/sys-depts/1")
        .send({ deptName: "新名称" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.deptName).toBe("新名称");
        });
    });
  });

  describe("DELETE /sys-depts/:id", () => {
    it("删除部门成功应返回更新后的对象", () => {
      mockSysDeptService.remove.mockResolvedValue({
        ...mockDept,
        deletedAt: new Date(),
      });

      return request(app.getHttpServer())
        .delete("/sys-depts/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });
  });

  describe("GET /sys-depts/:id/sensitive", () => {
    it("应返回服务端读取的敏感字段", () => {
      mockSysDeptService.revealSensitiveFields.mockResolvedValue({
        fields: { phone: "13800138000" },
      });

      return request(app.getHttpServer())
        .get("/sys-depts/1/sensitive?field=phone")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.fields.phone).toBe("13800138000");
          expect(
            mockSysDeptService.revealSensitiveFields,
          ).toHaveBeenCalledWith(
            BigInt(1),
            "phone",
            expect.objectContaining({ id: "1", isAdmin: true }),
            expect.objectContaining({ method: "GET" }),
          );
        });
    });
  });

  describe("边缘情况", () => {
    it("创建部门时多余字段应返回 400（forbidNonWhitelisted）", () => {
      return request(app.getHttpServer())
        .post("/sys-depts")
        .send({ deptName: "测试部门", extraField: "should-not-exist" })
        .expect(400);
    });

  });
});
