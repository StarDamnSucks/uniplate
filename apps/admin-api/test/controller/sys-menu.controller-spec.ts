/**
 * @file 菜单管理模块控制器契约测试
 *
 * 测试菜单管理接口：
 * - GET /sys-menus/tree 获取菜单树
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysMenuController } from "@/system/menu/sys-menu.controller";
import { SysMenuService } from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";

/** 模拟菜单服务 */
const mockSysMenuService = {
  tree: vi.fn(),
  listAll: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
};

/** 测试菜单树数据 */
const mockMenuTree = [
  {
    menuId: 1,
    menuName: "系统管理",
    parentId: 0,
    children: [
      { menuId: 2, menuName: "用户管理", parentId: 1, children: [] },
      { menuId: 3, menuName: "角色管理", parentId: 1, children: [] },
    ],
  },
];

describe("菜单管理模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysMenuController],
      providers: [{ provide: SysMenuService, useValue: mockSysMenuService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-menus/tree", () => {
    it("获取菜单树应返回嵌套结构", () => {
      mockSysMenuService.tree.mockResolvedValue(mockMenuTree);

      return request(app.getHttpServer())
        .get("/sys-menus/tree")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data)).toBe(true);
          expect(res.body.data[0].menuName).toBe("系统管理");
          expect(Array.isArray(res.body.data[0].children)).toBe(true);
          expect(res.body.data[0].children).toHaveLength(2);
        });
    });

    it("菜单树子节点应包含正确的父子关系", () => {
      mockSysMenuService.tree.mockResolvedValue(mockMenuTree);

      return request(app.getHttpServer())
        .get("/sys-menus/tree")
        .expect(200)
        .expect((res) => {
          const root = res.body.data[0];
          expect(root.parentId).toBe(0);
          expect(root.children[0].parentId).toBe(root.menuId);
          expect(root.children[1].parentId).toBe(root.menuId);
        });
    });
  });

  describe("GET /sys-menus", () => {
    it("管理用接口应返回包含按钮和停用项的完整菜单树", () => {
      mockSysMenuService.listAll.mockResolvedValue([
        {
          menuId: 1,
          menuName: "系统管理",
          menuType: 0,
          status: 1,
          children: [
            {
              menuId: 2,
              menuName: "新增用户",
              menuType: 2,
              status: 0,
              children: [],
            },
          ],
        },
      ]);

      return request(app.getHttpServer())
        .get("/sys-menus")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data[0].children[0]).toMatchObject({
            menuName: "新增用户",
            menuType: 2,
            status: 0,
          });
        });
    });
  });

  describe("POST /sys-menus", () => {
    it("创建菜单成功应返回菜单对象", () => {
      mockSysMenuService.create.mockResolvedValue({
        menuId: 4,
        menuName: "日志管理",
        parentId: 0,
        menuType: 0,
        orderNum: 4,
      });

      return request(app.getHttpServer())
        .post("/sys-menus")
        .send({ menuName: "日志管理", parentId: "0", menuType: 0, orderNum: 4 })
        .expect(201)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.menuName).toBe("日志管理");
        });
    });
  });

  describe("PATCH /sys-menus/:id", () => {
    it("更新菜单成功应返回更新后的对象", () => {
      mockSysMenuService.update.mockResolvedValue({
        menuId: 2,
        menuName: "用户管理(改)",
      });

      return request(app.getHttpServer())
        .patch("/sys-menus/2")
        .send({ menuName: "用户管理(改)" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.menuName).toBe("用户管理(改)");
        });
    });
  });

  describe("DELETE /sys-menus/:id", () => {
    it("删除菜单成功应返回结果", () => {
      mockSysMenuService.remove.mockResolvedValue({ success: true });

      return request(app.getHttpServer())
        .delete("/sys-menus/3")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });
  });

  describe("边缘情况", () => {
    it("创建菜单时多余字段应返回 400（forbidNonWhitelisted）", () => {
      return request(app.getHttpServer())
        .post("/sys-menus")
        .send({ menuName: "测试菜单", extraField: "should-not-exist" })
        .expect(400);
    });

  });
});
