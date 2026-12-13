/**
 * @file 菜单管理 page.tsx 接线测试
 *
 * 验证页面容器使用管理接口 getAllMenus（/sys-menus），
 * 而不是导航树接口 /sys-menus/tree。
 */
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import { renderWithProviders } from "@test/utils";
import { server } from "@test/mocks/server";

import Page from "../page";

describe("菜单管理 page.tsx", () => {
  it("应从 /sys-menus 加载管理菜单并渲染表格", async () => {
    server.use(
      http.get("/api/sys-menus", () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: [
            {
              menuId: "999",
              menuName: "管理接口专属菜单",
              menuType: 0,
              orderNum: 1,
              routerName: "",
              parentId: "0",
              path: "/system/custom",
              permission: null,
              metaInfo: "{}",
              status: 1,
              createTime: "2026-01-01T00:00:00.000Z",
              updateTime: "2026-01-01T00:00:00.000Z",
              children: [],
            },
          ],
        }),
      ),
      // 误用导航树接口时数据为空，测试应失败
      http.get("/api/sys-menus/tree", () =>
        HttpResponse.json({ code: 0, message: "ok", data: [] }),
      ),
    );
    window.history.pushState({}, "", "/system/menus");
    renderWithProviders(<Page />);

    expect(await screen.findByText("管理接口专属菜单")).toBeInTheDocument();
    expect(screen.getByText("菜单管理")).toBeInTheDocument();
  });
});
