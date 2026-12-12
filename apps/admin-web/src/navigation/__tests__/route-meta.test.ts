import { describe, expect, it } from "vitest";

import {
  buildRouteMeta,
  mergeRouteMeta,
  normalizeRoutePath,
} from "../route-meta";
import type { NavGroup } from "../sidebar/sidebar-items";

const groups: NavGroup[] = [
  {
    id: "home",
    label: "首页",
    items: [{ id: "dashboard", title: "工作台", url: "/dashboard/default" }],
  },
  {
    id: "system",
    label: "系统管理",
    items: [
      { id: "users", title: "用户管理", url: "/system/users" },
      {
        id: "logs",
        title: "日志管理",
        subItems: [
          { id: "op", title: "操作日志", url: "/system/logs/operation" },
        ],
      },
    ],
  },
];

describe("buildRouteMeta", () => {
  it("普通菜单使用分组名作为父级", () => {
    expect(buildRouteMeta(groups)["/system/users"]).toEqual({
      title: "用户管理",
      parents: ["系统管理"],
    });
  });

  it("子菜单使用父菜单名作为父级", () => {
    expect(buildRouteMeta(groups)["/system/logs/operation"]).toEqual({
      title: "操作日志",
      parents: ["系统管理", "日志管理"],
    });
  });

  it("工作台不显示父级", () => {
    expect(buildRouteMeta(groups)["/dashboard/default"]).toEqual({
      title: "工作台",
    });
  });

  it("后端路径带尾斜杠时工作台仍不显示父级", () => {
    expect(
      buildRouteMeta([
        {
          id: "home",
          label: "首页",
          items: [
            { id: "dashboard", title: "工作台", url: "/dashboard/default/" },
          ],
        },
      ])["/dashboard/default"],
    ).toEqual({ title: "工作台" });
  });

  it("忽略空 URL 与占位链接", () => {
    const meta = buildRouteMeta([
      { id: "g", items: [{ id: "a", title: "占位", url: "#" }] },
    ]);
    expect(meta).toEqual({});
  });
});

describe("mergeRouteMeta", () => {
  it("后端菜单改名后应覆盖静态兜底标题", () => {
    const merged = mergeRouteMeta(
      [
        {
          id: "system",
          label: "系统管理",
          items: [{ id: "users", title: "账号管理", url: "/system/users" }],
        },
      ],
      { "/system/users": { title: "用户管理", parents: ["系统管理"] } },
    );

    expect(merged["/system/users"]).toEqual({
      title: "账号管理",
      parents: ["系统管理"],
    });
  });

  it("后端菜单缺失时保留静态兜底", () => {
    const merged = mergeRouteMeta([], {
      "/system/users": { title: "用户管理" },
    });
    expect(merged["/system/users"]).toEqual({ title: "用户管理" });
  });

  it("后端菜单路径带尾斜杠时仍覆盖归一化后的 key", () => {
    const merged = mergeRouteMeta(
      [
        {
          id: "system",
          label: "系统管理",
          items: [{ id: "users", title: "账号管理", url: "/system/users/" }],
        },
      ],
      { "/system/users": { title: "用户管理", parents: ["系统管理"] } },
    );

    expect(merged["/system/users"]).toEqual({
      title: "账号管理",
      parents: ["系统管理"],
    });
    expect(merged["/system/users/"]).toBeUndefined();
  });
});

describe("normalizeRoutePath", () => {
  it("去掉尾斜杠但保留根路径", () => {
    expect(normalizeRoutePath("/system/users/")).toBe("/system/users");
    expect(normalizeRoutePath("/system/users///")).toBe("/system/users");
    expect(normalizeRoutePath("/")).toBe("/");
  });
});
