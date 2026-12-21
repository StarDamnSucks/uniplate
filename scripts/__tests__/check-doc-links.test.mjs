/**
 * @file Markdown 文档引用门禁单测
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkDocument,
  checkDocuments,
  collectAnchors,
  extractReferences,
  listTrackedMarkdown,
  slugifyHeading,
} from "../check-doc-links.mjs";
import { repoRoot } from "../lib/repo.mjs";

/**
 * 在临时目录里写入文件并返回根目录
 *
 * @param {Record<string, string>} files - 相对路径到内容的映射
 * @returns {string} 临时根目录
 */
function createWorkspace(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doc-links-"));
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

test("slugifyHeading 与 GitHub 锚点一致：中文、全角标点与英文混排", () => {
  assert.equal(slugifyHeading("工作区包源码级 exports（刻意选择）"), "工作区包源码级-exports刻意选择");
  assert.equal(slugifyHeading("CI 作业与分支保护"), "ci-作业与分支保护");
  assert.equal(slugifyHeading("  Hello, World!  "), "hello-world");
});

test("collectAnchors 处理重复标题、显式锚点并忽略围栏代码块", () => {
  const anchors = collectAnchors(
    ["# 标题", "## 重复", "## 重复", "```", "# 代码里的标题", "```", '<a name="legacy"></a>', '<h2 id="manual">x</h2>'].join("\n"),
  );
  assert.ok(anchors.has("标题"));
  assert.ok(anchors.has("重复"));
  assert.ok(anchors.has("重复-1"));
  assert.ok(!anchors.has("代码里的标题"));
  assert.ok(anchors.has("legacy"));
  assert.ok(anchors.has("manual"));
});

test("extractReferences 提取链接、图片、引用定义与反引号路径", () => {
  const refs = extractReferences(
    "[定义]: ./b.md [文档](../README.md) ![图](assets/a.png) 见 `docs/c.md#x` 与 `pnpm test`",
    7,
  );
  assert.deepEqual(
    refs.map((ref) => [ref.kind, ref.target]),
    [
      ["链接", "../README.md"],
      ["图片", "assets/a.png"],
      ["引用定义", "./b.md"],
      ["代码路径", "docs/c.md#x"],
    ],
  );
  assert.ok(refs.every((ref) => ref.line === 7));
});

test("合法链接、外部链接与同文件锚点不报告问题", () => {
  const root = createWorkspace({
    "docs/a.md": ["# A", "", "[同文件](#a) [外部](https://example.com/x) [邮件](mailto:a@b.c)", "[兄弟](../README.md#安装) [协议相对](//example.com)"].join("\n"),
    "README.md": ["# 安装", "", "内容"].join("\n"),
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/a.md")), []);
});

test("目标文件不存在时报告文件、行号与尝试过的路径", () => {
  const root = createWorkspace({
    "docs/a.md": ["# A", "", "第二行", "[断链](./missing.md)"].join("\n"),
  });
  const issues = checkDocument(root, path.join(root, "docs/a.md"));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].line, 4);
  assert.equal(issues[0].kind, "链接");
  assert.match(issues[0].reason, /目标不存在/);
  assert.match(issues[0].reason, /docs\/missing\.md/);
});

test("锚点不存在时报告，存在时通过（含 URL 编码与大小写）", () => {
  const root = createWorkspace({
    "README.md": ["# Hello World", "## 中文 标题"].join("\n"),
    "docs/ok.md": "[a](../README.md#hello-world) [b](../README.md#%E4%B8%AD%E6%96%87-%E6%A0%87%E9%A2%98) [c](../README.md#Hello-World)",
    "docs/bad.md": "[a](../README.md#nope)",
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/ok.md")), []);
  const issues = checkDocument(root, path.join(root, "docs/bad.md"));
  assert.equal(issues.length, 1);
  assert.match(issues[0].reason, /锚点不存在: #nope/);
});

test("查询串与 URL 编码在检查文件存在性时被正确处理", () => {
  const root = createWorkspace({
    "docs/有 空格.md": "# 标题",
    "docs/a.md": "[编码](./%E6%9C%89%20%E7%A9%BA%E6%A0%BC.md?plain=1#标题)",
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/a.md")), []);
});

test("以 / 开头的链接相对仓库根解析", () => {
  const root = createWorkspace({
    "docs/a.md": "[根](/README.md)",
    "README.md": "# 根",
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/a.md")), []);
});

test("围栏代码块里的示例链接不被检查", () => {
  const root = createWorkspace({
    "docs/a.md": ["```md", "[示例](./missing.md)", "```"].join("\n"),
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/a.md")), []);
});

test("反引号里的 .md 路径先按当前文件、再按仓库根解析", () => {
  const root = createWorkspace({
    "docs/database/runbook.md": "按 `AGENTS.md` 与 `migration-runbook.md` 执行",
    "docs/database/migration-runbook.md": "# 迁移",
    "AGENTS.md": "# 协作说明",
  });
  assert.deepEqual(checkDocument(root, path.join(root, "docs/database/runbook.md")), []);
});

test("反引号里的 .md 路径两处都不存在时报告", () => {
  const root = createWorkspace({
    "docs/database/runbook.md": "按 `AGENTS.md` 执行",
  });
  const issues = checkDocument(root, path.join(root, "docs/database/runbook.md"));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "代码路径");
  assert.equal(issues[0].target, "AGENTS.md");
});

test("checkCodePaths: false 时跳过反引号路径", () => {
  const root = createWorkspace({
    "docs/a.md": "按 `AGENTS.md` 执行",
  });
  assert.deepEqual(
    checkDocument(root, path.join(root, "docs/a.md"), { checkCodePaths: false }),
    [],
  );
});

test("仓库内所有被跟踪的 Markdown 引用都有效", () => {
  const root = repoRoot();
  assert.deepEqual(checkDocuments(root, listTrackedMarkdown(root)), []);
});
