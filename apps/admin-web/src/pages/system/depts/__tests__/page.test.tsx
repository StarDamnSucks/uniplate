/**
 * @file 部门管理 page.tsx 接线测试
 *
 * 验证页面容器使用管理接口 getDeptList（/sys-depts），并把数据传给 DeptTable。
 */
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import { renderWithProviders } from "@test/utils";
import { server } from "@test/mocks/server";

import Page from "../page";

describe("部门管理 page.tsx", () => {
  it("应从 /sys-depts 加载数据并渲染表格", async () => {
    server.use(
      http.get("/api/sys-depts", () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: [
            {
              deptId: "999",
              deptName: "部门管理接口专属",
              parentId: "0",
              ancestors: "0",
              orderNum: 1,
              status: 1,
              createTime: "2026-01-01T00:00:00.000Z",
              updateTime: "2026-01-01T00:00:00.000Z",
              children: [],
            },
          ],
        }),
      ),
      // 误用 options 接口时数据为空，测试应失败
      http.get("/api/sys-depts/options", () =>
        HttpResponse.json({ code: 0, message: "ok", data: [] }),
      ),
    );
    window.history.pushState({}, "", "/system/depts");
    renderWithProviders(<Page />);

    expect(await screen.findByText("部门管理接口专属")).toBeInTheDocument();
    expect(screen.getByText("部门管理")).toBeInTheDocument();
  });
});
