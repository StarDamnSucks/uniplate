/**
 * @file 响应格式转换单元测试
 *
 * 测试 ResponseTransformInterceptor 将数据包装并序列化为统一格式：
 * { code: 0, message: 'ok', data: T }
 */

import { Stream } from "node:stream";
import type { ExecutionContext } from "@nestjs/common";
import { firstValueFrom, of } from "rxjs";
import { ResponseTransformInterceptor } from "../response-transform.interceptor";

/** 构造响应对象时的可选状态 */
interface MockResponseOptions {
  statusCode?: number;
  headersSent?: boolean;
  headers?: Record<string, string>;
}

/** 拦截器实际用到的响应对象能力 */
interface MockHttpResponse {
  statusCode: number;
  headersSent: boolean;
  getHeader: (name: string) => string | undefined;
  setHeader: (name: string, value: string) => void;
}

/** 统一响应体形状 */
interface ApiBody {
  code: number;
  message: string;
  data: any;
}

/** 构造带响应对象的最小执行上下文 */
function createContext(responseOptions: MockResponseOptions = {}): {
  context: ExecutionContext;
  response: MockHttpResponse;
} {
  const headers = new Map<string, string>();
  for (const [name, value] of Object.entries(responseOptions.headers ?? {})) {
    headers.set(name.toLowerCase(), value);
  }
  const response: MockHttpResponse = {
    statusCode: responseOptions.statusCode ?? 200,
    headersSent: responseOptions.headersSent ?? false,
    getHeader: (name) => headers.get(name.toLowerCase()),
    setHeader: (name, value) => {
      headers.set(name.toLowerCase(), value);
    },
  };
  const context = {
    switchToHttp: () => ({
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, response };
}

/** 用给定的返回值构造 CallHandler */
function createHandler(data: unknown) {
  return { handle: () => of(data) };
}

describe("ResponseTransformInterceptor", () => {
  let interceptor: ResponseTransformInterceptor<any>;

  beforeEach(() => {
    interceptor = new ResponseTransformInterceptor();
  });

  /** 执行拦截器并把响应体解析为 JSON */
  async function interceptJson(
    data: unknown,
    responseOptions?: MockResponseOptions,
  ): Promise<{
    body: ApiBody;
    raw: string;
    response: MockHttpResponse;
  }> {
    const { context, response } = createContext(responseOptions);
    const raw = await firstValueFrom(
      interceptor.intercept(context, createHandler(data)),
    );
    expect(typeof raw).toBe("string");
    return { body: JSON.parse(raw) as ApiBody, raw, response };
  }

  it("应将对象数据包装为统一响应格式", async () => {
    const { body } = await interceptJson({ name: "test" });

    expect(body).toEqual({
      code: 0,
      message: "ok",
      data: { name: "test" },
    });
  });

  it("应正确包装 null 数据", async () => {
    const { body } = await interceptJson(null);

    expect(body).toEqual({ code: 0, message: "ok", data: null });
  });

  it("undefined 应归一为 data: null", async () => {
    const { body } = await interceptJson(undefined);

    expect(body).toEqual({ code: 0, message: "ok", data: null });
  });

  it("204 不应返回响应体", async () => {
    const { context } = createContext({ statusCode: 204 });
    await expect(
      firstValueFrom(
        interceptor.intercept(context, createHandler({ ignored: true })),
      ),
    ).rejects.toThrow();
  });

  it("响应已发出（@Res()）时不应再次包装", async () => {
    const { context } = createContext({ headersSent: true });
    await expect(
      firstValueFrom(
        interceptor.intercept(context, createHandler(undefined)),
      ),
    ).rejects.toThrow();
  });

  it("流式响应应原样透传", async () => {
    const stream = Stream.Readable.from(["chunk"]);
    const { context } = createContext();
    const result = await firstValueFrom(
      interceptor.intercept(context, createHandler(stream)),
    );

    expect(result).toBe(stream);
  });

  it("同一对象在兄弟分支重复出现时不应误判为循环引用", async () => {
    const shared = { id: BigInt(1), name: "shared" };
    const { body } = await interceptJson({ first: shared, second: shared });

    expect(body.data).toEqual({
      first: { id: "1", name: "shared" },
      second: { id: "1", name: "shared" },
    });
  });

  it("应正确包装数组数据", async () => {
    const { body } = await interceptJson([1, 2, 3]);

    expect(body).toEqual({ code: 0, message: "ok", data: [1, 2, 3] });
  });

  it("应将顶层与嵌套 BigInt 转为十进制字符串", async () => {
    const { body } = await interceptJson({
      id: BigInt("9007199254740993"),
      nested: { ids: [BigInt(1), BigInt(2)] },
    });

    expect(body.data).toEqual({
      id: "9007199254740993",
      nested: { ids: ["1", "2"] },
    });

    const topLevel = await interceptJson(BigInt(42));
    expect(topLevel.body.data).toBe("42");
  });

  it("应保留 Date 的 ISO 序列化语义", async () => {
    const { body } = await interceptJson({
      createdAt: new Date("2026-07-05T00:00:00.000Z"),
    });

    expect(body.data).toEqual({ createdAt: "2026-07-05T00:00:00.000Z" });
  });

  it("应将 Map 转为普通对象并转换其中的 BigInt", async () => {
    const { body } = await interceptJson({
      tags: new Map<string, unknown>([
        ["id", BigInt(7)],
        ["name", "x"],
      ]),
    });

    expect(body.data).toEqual({ tags: { id: "7", name: "x" } });
  });

  it("应将 Set 转为数组并转换其中的 BigInt", async () => {
    const { body } = await interceptJson({
      ids: new Set<unknown>([BigInt(1), "a", BigInt(2)]),
    });

    expect(body.data).toEqual({ ids: ["1", "a", "2"] });
  });

  it("应将 Buffer 转为 base64 字符串（含 Map 内的 Buffer）", async () => {
    const payload = Buffer.from("hello");
    const { body } = await interceptJson({
      payload,
      nested: new Map<string, unknown>([["raw", payload]]),
    });

    expect(body.data).toEqual({
      payload: "aGVsbG8=",
      nested: { raw: "aGVsbG8=" },
    });
  });

  it("应处理同一 Map 在兄弟分支重复出现", async () => {
    const shared = new Map<string, unknown>([["id", BigInt(1)]]);
    const { body } = await interceptJson({ first: shared, second: shared });

    expect(body.data).toEqual({
      first: { id: "1" },
      second: { id: "1" },
    });
  });

  it("循环引用应替换为 [Circular]", async () => {
    const obj: Record<string, unknown> = { id: BigInt(1) };
    obj["self"] = obj;
    const { body } = await interceptJson(obj);

    expect(body.data).toEqual({ id: "1", self: "[Circular]" });
  });

  it("嵌套循环引用应替换为 [Circular]", async () => {
    const a: Record<string, unknown> = { name: "a" };
    const b: Record<string, unknown> = { name: "b", ref: a };
    a["ref"] = b;
    const { body } = await interceptJson(a);

    expect(body.data).toEqual({
      name: "a",
      ref: { name: "b", ref: "[Circular]" },
    });
  });

  it("Map 自引用应替换为 [Circular]", async () => {
    const map = new Map<string, unknown>([
      ["id", BigInt(1)],
    ]);
    map.set("self", map);
    const { body } = await interceptJson({ map });

    expect(body.data).toEqual({
      map: { id: "1", self: "[Circular]" },
    });
  });

  it("Set 自引用应替换为 [Circular]", async () => {
    const set = new Set<unknown>();
    set.add(BigInt(1));
    set.add(set);
    const { body } = await interceptJson({ set });

    expect(body.data).toEqual({ set: ["1", "[Circular]"] });
  });

  it("经 Map 回到祖先对象的环应替换为 [Circular]", async () => {
    const data: Record<string, unknown> = {};
    const map = new Map<string, unknown>([["parent", data]]);
    data["map"] = map;
    const { body } = await interceptJson(data);

    expect(body.data).toEqual({ map: { parent: "[Circular]" } });
  });

  it("未设置 Content-Type 时应设置为 JSON", async () => {
    const { response } = await interceptJson({ name: "test" });

    expect(response.getHeader("Content-Type")).toMatch(/^application\/json/);
  });

  it("已有 Content-Type 时不应覆盖", async () => {
    const { response } = await interceptJson(
      { name: "test" },
      { headers: { "Content-Type": "application/vnd.uniplate+json" } },
    );

    expect(response.getHeader("Content-Type")).toBe(
      "application/vnd.uniplate+json",
    );
  });
});
