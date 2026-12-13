/**
 * @file 侧栏导航测试
 *
 * 覆盖折叠菜单随路由自动展开、禁用菜单不可导航。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  RouterProvider,
  createMemoryRouter,
  useLocation,
} from "react-router-dom";
import { describe, expect, it } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { NavGroup } from "@/navigation/sidebar/sidebar-items";

import { NavMain } from "../nav-main";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderNav(initialPath: string, items: NavGroup[]) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <>
            <NavMain items={items} />
            <LocationProbe />
          </>
        ),
      },
    ],
    { initialEntries: [initialPath] },
  );

  render(
    <TooltipProvider>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </TooltipProvider>,
  );

  return router;
}

const groups: NavGroup[] = [
  {
    id: "system",
    label: "系统管理",
    items: [
      {
        id: "system-parent",
        title: "系统设置",
        subItems: [{ id: "users", title: "用户管理", url: "/system/users" }],
      },
    ],
  },
];

describe("NavMain", () => {
  it("路由进入子页面时应自动展开父级菜单", async () => {
    const router = renderNav("/dashboard/default", groups);

    expect(screen.queryByText("用户管理")).not.toBeInTheDocument();

    await act(async () => {
      await router.navigate("/system/users");
    });

    await waitFor(() =>
      expect(screen.getByText("用户管理")).toBeInTheDocument(),
    );
  });

  it("禁用菜单点击后不应导航", async () => {
    const disabledGroups: NavGroup[] = [
      {
        id: "disabled",
        items: [
          {
            id: "disabled-link",
            title: "停用页面",
            url: "/disabled",
            disabled: true,
          },
        ],
      },
    ];
    renderNav("/dashboard/default", disabledGroups);

    await userEvent.click(screen.getByText("停用页面"));

    expect(screen.getByTestId("location")).toHaveTextContent(
      "/dashboard/default",
    );
  });
});
