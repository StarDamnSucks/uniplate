/**
 * @file ToNumber 装饰器测试
 */
import { plainToInstance } from "class-transformer";
import { ToInt, ToNumber } from "../to-number.decorator";

class NumberSample {
  @ToNumber()
  value?: number;
}

class IntSample {
  @ToInt()
  value?: number;
}

describe("ToNumber 装饰器", () => {
  it("空串应按未传处理", () => {
    expect(plainToInstance(NumberSample, { value: "" }).value).toBeUndefined();
  });

  it("纯空白串应按未传处理", () => {
    expect(
      plainToInstance(NumberSample, { value: "   " }).value,
    ).toBeUndefined();
  });

  it('"0" 应转成 0，而不是被当成未传', () => {
    expect(plainToInstance(NumberSample, { value: "0" }).value).toBe(0);
  });

  it("数字字符串应转成对应数字", () => {
    expect(plainToInstance(NumberSample, { value: "10" }).value).toBe(10);
  });

  it("已是数字时应原样返回", () => {
    expect(plainToInstance(NumberSample, { value: 0 }).value).toBe(0);
  });

  it("缺省时应为 undefined", () => {
    expect(plainToInstance(NumberSample, {}).value).toBeUndefined();
  });

  it("非数字字符串应保持原样，交给校验器报错", () => {
    expect(plainToInstance(NumberSample, { value: "abc" }).value).toBe("abc");
  });

  it.each(["0x10", "1e3", "1.5"])(
    "%s 不应被 Number() 静默解析",
    (value) => {
      expect(plainToInstance(NumberSample, { value }).value).toBe(value);
    },
  );

  it("布尔与数组应保持原样", () => {
    expect(plainToInstance(NumberSample, { value: true }).value).toBe(true);
    expect(plainToInstance(NumberSample, { value: [] }).value).toEqual([]);
  });

  it("带符号的整数应正常转换", () => {
    expect(plainToInstance(NumberSample, { value: "-1" }).value).toBe(-1);
    expect(plainToInstance(NumberSample, { value: " 10 " }).value).toBe(10);
  });
});

describe("ToInt 装饰器", () => {
  it.each(["", "   ", true, [], {}, "abc", "0x10", "1e3", "1.5"])(
    "非法值 %p 应保持原样，交给校验器拒绝",
    (value) => {
      expect(plainToInstance(IntSample, { value }).value).toEqual(value);
    },
  );

  it('"0" 应转成 0，而不是被当成未传', () => {
    expect(plainToInstance(IntSample, { value: "0" }).value).toBe(0);
  });

  it("合法整数应正常转换", () => {
    expect(plainToInstance(IntSample, { value: " 10 " }).value).toBe(10);
    expect(plainToInstance(IntSample, { value: "-1" }).value).toBe(-1);
  });

  it("已是数字时原样返回", () => {
    expect(plainToInstance(IntSample, { value: 0 }).value).toBe(0);
  });

  it("缺省时为 undefined", () => {
    expect(plainToInstance(IntSample, {}).value).toBeUndefined();
  });
});
