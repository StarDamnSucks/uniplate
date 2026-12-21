/**
 * @file 路由权限扫描器单测
 *
 * 扫描器本身是门禁的眼睛：如果它漏识别多行装饰器或注释掉的装饰器，
 * 「新路由必须有权限」的门禁就会假绿。
 */
import { describe, expect, it } from "vitest";

import { extractRouteDeclarations } from "./permission-decorator-scanner";

const SAMPLE = `
import { Controller, Get, Post, Patch, Delete, Body, Param } from "@nestjs/common";
import { Public } from "@uniplate/system-core";
import { RequirePermissions } from "@uniplate/system-core";
import { RequireAnyPermissions } from "@uniplate/system-core";

@Controller("sys-demo")
export class DemoController {
  @Get()
  @RequirePermissions("demo:list")
  async list() {}

  @Get("options")
  @RequireAnyPermissions(
    "demo:list",
    "demo:edit",
  )
  async options() {}

  @Get("health")
  @Public()
  async health() {}

  @Patch(":id")
  async update(@Param("id") id: string, @Body() body: unknown) {}

  // @Get("commented")
  // @RequirePermissions("demo:commented")
  // async commented() {}

  /* @Delete("blocked")
     @RequirePermissions("demo:blocked") */
  @Delete(":id")
  @RequirePermissions("demo:remove")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async remove() {}
}
`;

describe("extractRouteDeclarations", () => {
  const routes = extractRouteDeclarations(SAMPLE, "demo.controller.ts");

  it("应识别全部真实路由并带上权限装饰器", () => {
    expect(routes.map((route) => `${route.method} ${route.fullPath}`)).toEqual([
      "get /sys-demo",
      "get /sys-demo/options",
      "get /sys-demo/health",
      "patch /sys-demo/:id",
      "delete /sys-demo/:id",
    ]);

    const list = routes.find((route) => route.path === "");
    expect(list?.permissions).toEqual(["demo:list"]);

    const options = routes.find((route) => route.path === "options");
    expect(options?.anyPermissions).toEqual(["demo:list", "demo:edit"]);

    const health = routes.find((route) => route.path === "health");
    expect(health?.isPublic).toBe(true);

    const remove = routes.find((route) => route.method === "delete");
    expect(remove?.permissions).toEqual(["demo:remove"]);
  });

  it("应发现缺失权限装饰器的路由", () => {
    const update = routes.find((route) => route.method === "patch");
    expect(update).toBeDefined();
    expect(update?.permissions).toEqual([]);
    expect(update?.anyPermissions).toEqual([]);
    expect(update?.isPublic).toBe(false);
  });

  it("应忽略被注释掉的路由", () => {
    expect(routes.some((route) => route.path === "commented")).toBe(false);
    expect(routes.some((route) => route.path === "blocked")).toBe(false);
  });

  it("应展开数组形式的多个路由路径", () => {
    const source = `
import { Controller, Get } from "@nestjs/common";

@Controller("sys-demo")
export class MultiRouteController {
  @Get(["health", "health/ready"])
  async health() {}
}
`;
    const declarations = extractRouteDeclarations(
      source,
      "multi-route.controller.ts",
    );
    expect(
      declarations.map((route) => `${route.method} ${route.fullPath}`),
    ).toEqual(["get /sys-demo/health", "get /sys-demo/health/ready"]);
  });
});
