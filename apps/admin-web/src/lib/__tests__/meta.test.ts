import { describe, expect, it } from "vitest";

import { getStatusMeta, LOGIN_STATUS_META } from "../meta";

describe("getStatusMeta", () => {
  it("已知状态返回对应元数据", () => {
    expect(getStatusMeta(LOGIN_STATUS_META, 1).label).toBe("成功");
  });

  it("未知状态返回带状态值的兜底元数据", () => {
    const meta = getStatusMeta(LOGIN_STATUS_META, 9);
    expect(meta.label).toBe("状态 9");
    expect(meta.className).toContain("muted-foreground");
  });
});
