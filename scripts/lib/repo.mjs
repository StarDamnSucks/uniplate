/**
 * @file 门禁脚本共享工具
 *
 * 统一仓库根定位、文件遍历、主模块判定与注释剥离，避免各脚本各自实现
 * `process.cwd()` 版本后在子目录执行时行为不一致。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根目录（从 scripts/lib 上溯两级，不依赖 process.cwd()） */
export function repoRoot() {
  return path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
}

/**
 * 递归收集文件绝对路径
 *
 * @param {string} dir - 起始目录
 * @param {{ skip?: Set<string>, extensions?: Set<string> }} [options] - 跳过目录与扩展名
 * @returns {string[]} 文件绝对路径
 */
export function walk(dir, options = {}) {
  const skip = options.skip ?? new Set(["node_modules", "dist", "coverage"]);
  const extensions =
    options.extensions ?? new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, options));
    else if (extensions.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

/**
 * 是否由命令行直接执行（被 import 时不跑检查）
 *
 * 用 realpath 比较，兼容 macOS 的 /tmp -> /private/tmp 软链。
 *
 * @param {string} importMetaUrl - 调用方的 import.meta.url
 * @returns {boolean}
 */
export function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(fileURLToPath(importMetaUrl)) ===
      fs.realpathSync(path.resolve(process.argv[1]))
    );
  } catch {
    return false;
  }
}

/**
 * 把一段注释替换为等长的空白，保留换行以维持行号
 */
function maskComment(text, start, end) {
  let masked = "";
  for (let i = start; i < end; i += 1) {
    masked += text[i] === "\n" ? "\n" : " ";
  }
  return masked;
}

/**
 * 去掉 JS/TS 注释并保留字符串字面量
 *
 * 注释替换为等长空白、保留换行，确保后续行号不漂移。
 *
 * @param {string} source - 源码
 * @returns {string} 去注释后的源码
 */
export function stripComments(source) {
  let out = "";
  let i = 0;
  let quote = null;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      const start = i;
      while (i < n && source[i] !== "\n") i += 1;
      out += maskComment(source, start, i);
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      out += maskComment(source, start, i);
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}
