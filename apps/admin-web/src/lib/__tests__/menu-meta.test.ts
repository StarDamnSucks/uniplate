import { describe, expect, it } from "vitest";

import { parseMenuMeta } from "../menu-meta";

describe("parseMenuMeta", () => {
  it("应解析合法 JSON 对象", () => {
    expect(parseMenuMeta('{"icon":"user","hidden":true}')).toEqual({
      icon: "user",
      hidden: true,
    });
  });

  it("空值、非法 JSON、数组和非对象都应回退为空对象", () => {
    expect(parseMenuMeta(null)).toEqual({});
    expect(parseMenuMeta("")).toEqual({});
    expect(parseMenuMeta("not-json")).toEqual({});
    expect(parseMenuMeta("[1,2]")).toEqual({});
    expect(parseMenuMeta("null")).toEqual({});
    expect(parseMenuMeta("42")).toEqual({});
  });
});
