/**
 * @file Trim 装饰器测试
 */
import { plainToInstance } from "class-transformer";
import { Trim } from "../trim.decorator";

class TextSample {
  @Trim()
  value!: string;
}

class UnknownSample {
  @Trim()
  value!: unknown;
}

describe("Trim 装饰器", () => {
  it("应去除字符串首尾空白", () => {
    const dto = plainToInstance(TextSample, { value: "  admin  " });
    expect(dto.value).toBe("admin");
  });

  it("非字符串应原样返回", () => {
    const dto = plainToInstance(UnknownSample, { value: 123 });
    expect(dto.value).toBe(123);
  });
});
