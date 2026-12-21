#!/usr/bin/env node
/**
 * @file Markdown 文档引用门禁
 *
 * 背景（#362）：文档里指向仓库中不存在的文件或锚点时，读者按指引找不到资料，
 * 而这类断链很难靠人工核对发现。本脚本校验 Markdown 中的相对链接、图片、
 * 引用式链接定义、锚点，以及反引号里的 `.md` 路径。
 *
 * 默认只扫描 git 跟踪的文件：新克隆与 CI 中不存在被 `.gitignore` 忽略的本地材料，
 * 若把本地文档也算进“仓库内链接”就会自相矛盾。需要连带检查主工作区的内部文档时，
 * 把路径作为参数传入：
 *
 *   node scripts/check-doc-links.mjs AGENTS.md
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/** 反引号中可被当作文档路径检查的形态：以 .md 结尾，可选锚点 */
const CODE_PATH_PATTERN = /^[\w.@/-]+\.md(?:#[\w.\-\u4e00-\u9fff]+)?$/;

/** 带协议的外部目标（http:、mailto:、data: 等） */
const EXTERNAL_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

/**
 * 计算 GitHub 风格标题锚点
 *
 * 规则与 github-slugger 一致：小写、去掉标点与符号、空白转连字符，
 * 保留 Unicode 字母/数字/组合符与 `-`、`_`。
 *
 * @param {string} heading - 标题原文（可含行内 Markdown）
 * @returns {string} 锚点
 */
export function slugifyHeading(heading) {
  return heading
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

/**
 * 去掉标题里的行内 Markdown，只留下 GitHub 生成锚点时采用的文本
 *
 * @param {string} heading - 标题原文
 * @returns {string} 纯文本标题
 */
function headingText(heading) {
  return heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "");
}

/**
 * 收集一个 Markdown 文件可被链接的锚点
 *
 * 包含 ATX 标题（重复标题按 GitHub 规则追加 `-1`、`-2`）与显式 HTML
 * 锚点（`<a name="...">`、`id="..."`）。围栏代码块内的内容不计入。
 *
 * @param {string} markdown - Markdown 原文
 * @returns {Set<string>} 锚点集合
 */
export function collectAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  let fence = null;

  for (const line of markdown.split("\n")) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;

    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      let slug = slugifyHeading(headingText(heading[1]));
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      if (count > 0) slug = `${slug}-${count}`;
      anchors.add(slug);
    }

    for (const match of line.matchAll(/\b(?:id|name)="([^"]+)"/g)) {
      anchors.add(match[1]);
    }
  }

  return anchors;
}

/**
 * 把行内代码替换为等长空白，避免把反引号里的示例当成真实链接
 *
 * @param {string} line - 单行 Markdown
 * @returns {string} 掩码后的行
 */
function maskCodeSpans(line) {
  return line.replace(/(`+)[^`]*?\1/g, (span) => " ".repeat(span.length));
}

/**
 * 提取一行中的引用
 *
 * @param {string} line - 单行 Markdown
 * @param {number} lineNumber - 1 起始的行号
 * @param {{ checkCodePaths?: boolean }} options - 是否检查反引号中的 `.md` 路径
 * @returns {{ line: number, target: string, kind: string }[]} 引用列表
 */
export function extractReferences(line, lineNumber, options = {}) {
  const checkCodePaths = options.checkCodePaths ?? true;
  const refs = [];
  const masked = maskCodeSpans(line);

  const inline = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of masked.matchAll(inline)) {
    const target = match[1].replace(/^<|>$/g, "");
    refs.push({
      line: lineNumber,
      target,
      kind: match[0].startsWith("!") ? "图片" : "链接",
    });
  }

  const definition = /^\s{0,3}\[[^\]]+\]:\s*(\S+)/.exec(masked);
  if (definition) {
    refs.push({ line: lineNumber, target: definition[1], kind: "引用定义" });
  }

  if (checkCodePaths) {
    for (const match of line.matchAll(/(`+)([^`]*?)\1/g)) {
      const token = match[2].trim();
      if (CODE_PATH_PATTERN.test(token)) {
        refs.push({ line: lineNumber, target: token, kind: "代码路径" });
      }
    }
  }

  return refs;
}

/**
 * 判断目标是否为需要跳过的外部链接
 *
 * @param {string} target - 链接目标
 * @returns {boolean} 是否跳过
 */
function isExternal(target) {
  return target.startsWith("//") || EXTERNAL_PATTERN.test(target);
}

/**
 * 检查单个文档的所有引用
 *
 * 链接按 Markdown 语义相对当前文件解析（以 `/` 开头的相对仓库根）。
 * 反引号里的路径是叙述性引用，先按当前文件解析，再退回仓库根。
 *
 * @param {string} root - 仓库根目录
 * @param {string} file - 被检查文件的绝对路径
 * @param {{ checkCodePaths?: boolean }} [options] - 检查选项
 * @returns {{ file: string, line: number, kind: string, target: string, reason: string }[]} 问题列表
 */
export function checkDocument(root, file, options = {}) {
  const markdown = fs.readFileSync(file, "utf8");
  const relativeFile = path.relative(root, file).split(path.sep).join("/");
  const issues = [];
  let fence = null;

  markdown.split("\n").forEach((line, index) => {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      return;
    }
    if (fence !== null) return;

    for (const ref of extractReferences(line, index + 1, options)) {
      const reason = validateReference(root, file, ref);
      if (reason) {
        issues.push({ file: relativeFile, ...ref, reason });
      }
    }
  });

  return issues;
}

/**
 * 校验单个引用目标
 *
 * @param {string} root - 仓库根目录
 * @param {string} file - 引用所在文件
 * @param {{ target: string, kind: string }} ref - 引用
 * @returns {string | null} 问题描述；合法时返回 null
 */
function validateReference(root, file, ref) {
  const { target, kind } = ref;
  if (isExternal(target)) return null;

  const [rawPath, rawFragment] = target.split("#");
  const rawQueryless = rawPath.split("?")[0];
  let targetPath;
  try {
    targetPath = decodeURIComponent(rawQueryless);
  } catch {
    return "路径不是合法的 URL 编码";
  }

  if (!targetPath) {
    return checkAnchor(file, rawFragment);
  }

  const candidates = targetPath.startsWith("/")
    ? [path.join(root, targetPath.slice(1))]
    : [path.resolve(path.dirname(file), targetPath)];
  if (kind === "代码路径" && !targetPath.startsWith("/")) {
    candidates.push(path.resolve(root, targetPath));
  }

  const resolved = candidates.find((candidate) => fs.existsSync(candidate));
  if (!resolved) {
    return `目标不存在（尝试 ${candidates
      .map((candidate) => path.relative(root, candidate).split(path.sep).join("/"))
      .join("、")}）`;
  }

  if (!rawFragment || path.extname(resolved) !== ".md") return null;
  return checkAnchor(resolved, rawFragment);
}

/**
 * 校验锚点在目标文档中存在
 *
 * @param {string} file - 目标 Markdown 文件
 * @param {string} fragment - 锚点（不含 `#`）
 * @returns {string | null} 问题描述；合法时返回 null
 */
function checkAnchor(file, fragment) {
  let anchor;
  try {
    anchor = decodeURIComponent(fragment);
  } catch {
    return "锚点不是合法的 URL 编码";
  }

  const anchors = collectAnchors(fs.readFileSync(file, "utf8"));
  if (anchors.has(anchor) || anchors.has(anchor.toLowerCase())) return null;
  return `锚点不存在: #${anchor}`;
}

/**
 * 列出 git 跟踪的 Markdown 文件（相对仓库根）
 *
 * @param {string} root - 仓库根目录
 * @returns {string[]} 相对路径
 */
export function listTrackedMarkdown(root) {
  const output = execFileSync("git", ["ls-files", "-z", "--", "*.md"], {
    cwd: root,
    encoding: "utf8",
  });
  return output.split("\0").filter(Boolean);
}

/**
 * 批量检查文档
 *
 * @param {string} root - 仓库根目录
 * @param {string[]} files - 相对仓库根的 Markdown 路径
 * @param {{ checkCodePaths?: boolean }} [options] - 检查选项
 * @returns {{ file: string, line: number, kind: string, target: string, reason: string }[]} 问题列表
 */
export function checkDocuments(root, files, options = {}) {
  return files.flatMap((file) => checkDocument(root, path.resolve(root, file), options));
}

if (isMainModule(import.meta.url)) {
  const root = repoRoot();
  const extra = process.argv.slice(2);
  const files = [...new Set([...listTrackedMarkdown(root), ...extra])];
  const issues = checkDocuments(root, files);

  if (issues.length > 0) {
    console.error("✖ Markdown 文档引用检查失败：");
    for (const issue of issues) {
      console.error(`  ${issue.file}:${issue.line} [${issue.kind}] ${issue.target}：${issue.reason}`);
    }
    console.error("\n请修正引用，或把确实不随仓库发布的材料从被检查文档中移除。");
    process.exit(1);
  }

  console.log(`✔ Markdown 文档引用完整（${files.length} 个文件）`);
}
