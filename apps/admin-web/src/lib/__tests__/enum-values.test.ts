import { describe, expect, it } from "vitest";
import { DATA_SCOPE, MENU_TYPE, STATUS } from "@uniplate/contracts/client";

import { parseDataScope, parseMenuType, parseStatus } from "../enum-values";

describe("parseStatus", () => {
  it("解析启用与停用", () => {
    expect(parseStatus("1")).toBe(STATUS.ENABLED);
    expect(parseStatus("0")).toBe(STATUS.DISABLED);
  });

  it("非法值回退到启用", () => {
    expect(parseStatus("9")).toBe(STATUS.ENABLED);
    expect(parseStatus("")).toBe(STATUS.ENABLED);
  });
});

describe("parseMenuType", () => {
  it("解析目录、菜单与按钮", () => {
    expect(parseMenuType("0")).toBe(MENU_TYPE.DIRECTORY);
    expect(parseMenuType("1")).toBe(MENU_TYPE.MENU);
    expect(parseMenuType("2")).toBe(MENU_TYPE.BUTTON);
  });

  it("非法值回退到菜单", () => {
    expect(parseMenuType("9")).toBe(MENU_TYPE.MENU);
  });
});

describe("parseDataScope", () => {
  it("解析全部数据权限范围", () => {
    expect(parseDataScope("1")).toBe(DATA_SCOPE.ALL);
    expect(parseDataScope("2")).toBe(DATA_SCOPE.CUSTOM);
    expect(parseDataScope("3")).toBe(DATA_SCOPE.DEPT);
    expect(parseDataScope("4")).toBe(DATA_SCOPE.DEPT_AND_CHILD);
    expect(parseDataScope("5")).toBe(DATA_SCOPE.SELF);
  });

  it("非法值回退到仅本人", () => {
    expect(parseDataScope("9")).toBe(DATA_SCOPE.SELF);
  });
});
