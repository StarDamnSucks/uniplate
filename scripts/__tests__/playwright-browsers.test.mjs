import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  LOCAL_BROWSERS_PATH,
  pickBrowsersPath,
  withBrowsersPath,
} from "../lib/playwright-browsers.mjs";

describe("pickBrowsersPath", () => {
  it("显式环境变量优先于项目内缓存", () => {
    assert.equal(
      pickBrowsersPath({
        envPath: "/custom/browsers",
        forceLocal: true,
        localExists: true,
      }),
      "/custom/browsers",
    );
  });

  it("安装时即使目录不存在也指向项目内路径", () => {
    assert.equal(
      pickBrowsersPath({ forceLocal: true, localExists: false }),
      LOCAL_BROWSERS_PATH,
    );
  });

  it("项目内已安装时优先使用项目内缓存", () => {
    assert.equal(
      pickBrowsersPath({ localExists: true }),
      LOCAL_BROWSERS_PATH,
    );
  });

  it("未安装且未显式指定时回退默认缓存", () => {
    assert.equal(pickBrowsersPath({ localExists: false }), undefined);
  });
});

describe("withBrowsersPath", () => {
  const original = process.env.PLAYWRIGHT_BROWSERS_PATH;

  afterEach(() => {
    if (original === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = original;
  });

  it("注入路径且不修改入参环境对象", () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "/custom/browsers";
    const env = { FOO: "1" };

    const result = withBrowsersPath(env);

    assert.deepEqual(result, {
      FOO: "1",
      PLAYWRIGHT_BROWSERS_PATH: "/custom/browsers",
    });
    assert.deepEqual(env, { FOO: "1" });
  });
});
