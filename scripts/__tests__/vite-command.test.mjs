/**
 * @file Vite 启动命令单测
 *
 * 覆盖 #384：并行 E2E 的多个 shard 共用 admin-web 项目目录，
 * 只有显式 --bypass-lock 才能同时启动多个 Vite dev server。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { buildViteCommand } from "../../tests/shared/vite-command.mjs";

test("默认命令不绕过 Vite command lock", () => {
  assert.equal(buildViteCommand({}), "node node_modules/vite/bin/vite.js");
});

test("分片模式给 Vite 加 --bypass-lock", () => {
  assert.equal(
    buildViteCommand({ E2E_VITE_BYPASS_LOCK: "1" }),
    "node node_modules/vite/bin/vite.js --bypass-lock",
  );
});
