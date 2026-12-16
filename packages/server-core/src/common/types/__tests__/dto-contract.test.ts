/**
 * @file 响应 DTO 契约类型工具测试
 *
 * expectTypeOf 是编译期断言：这些用例由 tsc 校验，运行时不做实际比较。
 */

import { describe, it, expectTypeOf } from "vitest";
import type { DtoConforms, Serialized } from "../dto-contract";

describe("dto-contract 类型工具", () => {
  it("Serialized 把 bigint/Date 映射为 string，并保留 null 与嵌套结构", () => {
    type Actual = {
      id: bigint;
      at: Date;
      parentId: bigint | null;
      child: { at: Date } | null;
      tags: string[];
    };

    expectTypeOf<Serialized<Actual>>().toEqualTypeOf<{
      id: string;
      at: string;
      parentId: string | null;
      child: { at: string } | null;
      tags: string[];
    }>();
  });

  it("DtoConforms 在字段集不一致时为 false", () => {
    type Actual = { id: bigint; name: string };
    type Dto = { id: string };

    expectTypeOf<DtoConforms<Actual, Dto>>().toEqualTypeOf<false>();
  });

  it("DtoConforms 在字段类型不一致时为 false", () => {
    type Actual = { id: bigint; count: string };
    type Dto = { id: string; count: number };

    expectTypeOf<DtoConforms<Actual, Dto>>().toEqualTypeOf<false>();
  });

  it("DtoConforms 在序列化后完全匹配时为 true", () => {
    type Actual = { id: bigint; at: Date; remark: string | null };
    type Dto = { id: string; at: string; remark: string | null };

    expectTypeOf<DtoConforms<Actual, Dto>>().toEqualTypeOf<true>();
  });
});
