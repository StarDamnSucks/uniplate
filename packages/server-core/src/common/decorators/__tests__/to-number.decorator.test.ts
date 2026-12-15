/**
 * @file ToNumber 装饰器测试
 */
import { plainToInstance } from "class-transformer";
import { ToNumber } from "../to-number.decorator";

class NumberSample {
  @ToNumber()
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

  it("非数字字符串应转成 NaN，交给校验器报错", () => {
    expect(
      Number.isNaN(plainToInstance(NumberSample, { value: "abc" }).value),
    ).toBe(true);
  });
});
