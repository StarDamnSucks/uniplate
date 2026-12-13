/**
 * @file 菜单图标映射测试
 */
import { describe, expect, it } from "vitest";
import { Settings } from "lucide-react";

import { getMenuIcon } from "../menu-icons";

describe("getMenuIcon", () => {
  it("正常图标仍应命中映射", () => {
    expect(getMenuIcon("ep:user")).not.toBe(Settings);
  });

  it("原型链属性应回退默认图标，避免侧栏渲染崩溃", () => {
    expect(getMenuIcon("constructor")).toBe(Settings);
    expect(getMenuIcon("__proto__")).toBe(Settings);
    expect(getMenuIcon("toString")).toBe(Settings);
  });
});
