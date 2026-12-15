#!/usr/bin/env node
/**
 * @file 供应链引用固定检查
 *
 * 可变 tag 可被上游重新指向：同一 tag 可能在某天对应不同镜像或 Action，导致
 * 生产在无代码变更时拉到新内容，或被供应链投毒。本门禁要求：
 * - `.github/workflows/*.yml` 的 `uses:` 固定为 40 位 commit SHA，并保留版本注释；
 * - 工作流 `image:`（services 容器）、`docker-compose*.yml` 的 `image:` 带 `@sha256:<64位>`；
 * - `docker/Dockerfile*` 的 `FROM` 镜像（阶段别名除外）与 `# syntax=` 指令带 `@sha256:<64位>`；
 * - `scripts/*.sh` 的 `*_IMAGE=` 变量带 `@sha256:<64位>`。
 *
 * 带 `build:` 的 compose 服务（本地构建镜像）不要求 digest。
 * 扫描面为空时 fail-closed，避免路径写错后门禁空转通过。
 */
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/** 镜像 digest 引用：`@sha256:` + 64 位小写十六进制 */
const DIGEST_RE = /@sha256:[0-9a-f]{64}$/;
/** GitHub Actions 固定引用的完整 commit SHA（40 位小写十六进制） */
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
/** 版本注释（如 `# v4.4.0`），保留可读的版本号 */
const VERSION_COMMENT_RE = /^v?\d+(?:\.\d+)*(?:\s|$)/;

/**
 * 创建一条违规记录
 *
 * @param {string} file - 仓库相对路径
 * @param {number} line - 行号
 * @param {string} message - 违规说明
 * @returns {{ file: string, line: number, message: string }}
 */
function violation(file, line, message) {
  return { file, line, message };
}

/**
 * 检查 GitHub Actions 工作流
 *
 * @param {string} source - 工作流文件内容
 * @param {string} file - 仓库相对路径
 * @returns {{ file: string, line: number, message: string }[]} 违规列表
 */
export function checkWorkflowSource(source, file) {
  const violations = [];
  const lines = source.split(/\r?\n/);

  lines.forEach((raw, index) => {
    const line = raw.trimEnd();
    const lineNo = index + 1;

    const uses = line.match(/^\s*(?:-\s+)?uses:\s*(\S+)(?:\s+#\s*(.*))?$/);
    if (uses) {
      const ref = uses[1];
      const comment = uses[2]?.trim() ?? "";

      // 仓库内本地 action（uses: ./...）不涉及远程供应链
      if (ref.startsWith("./")) return;

      // docker:// 形式的 action 等同镜像引用，必须固定 digest
      if (ref.startsWith("docker://")) {
        if (!DIGEST_RE.test(ref.slice("docker://".length))) {
          violations.push(
            violation(file, lineNo, `uses 镜像引用未固定 digest: ${ref}`),
          );
        }
        return;
      }

      const at = ref.lastIndexOf("@");
      const sha = at === -1 ? "" : ref.slice(at + 1);
      if (!COMMIT_SHA_RE.test(sha)) {
        violations.push(
          violation(file, lineNo, `uses 未固定为 40 位 commit SHA: ${ref}`),
        );
        return;
      }
      if (!VERSION_COMMENT_RE.test(comment)) {
        violations.push(
          violation(
            file,
            lineNo,
            `uses 缺少版本注释（如 # v4.4.0）: ${ref}`,
          ),
        );
      }
      return;
    }

    const image = line.match(/^\s*image:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/);
    if (image && !DIGEST_RE.test(image[1])) {
      violations.push(
        violation(file, lineNo, `服务容器镜像未固定 digest: ${image[1]}`),
      );
    }
  });

  return violations;
}

/**
 * 检查 Dockerfile 的 FROM 镜像与 syntax 指令
 *
 * @param {string} source - Dockerfile 内容
 * @param {string} file - 仓库相对路径
 * @returns {{ file: string, line: number, message: string }[]} 违规列表
 */
export function checkDockerfileSource(source, file) {
  const violations = [];
  const lines = source.split(/\r?\n/);
  /** 已声明的构建阶段别名（大小写不敏感） */
  const stages = new Set();

  lines.forEach((raw, index) => {
    const line = raw.trim();
    const lineNo = index + 1;

    const syntax = line.match(/^#\s*syntax=(\S+)$/i);
    if (syntax) {
      if (!DIGEST_RE.test(syntax[1])) {
        violations.push(
          violation(file, lineNo, `syntax 指令未固定 digest: ${syntax[1]}`),
        );
      }
      return;
    }

    const from = line.match(
      /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?$/i,
    );
    if (!from) return;

    const image = from[1];
    const alias = from[2];
    const isStageRef = stages.has(image.toLowerCase());

    if (!isStageRef && !DIGEST_RE.test(image)) {
      violations.push(
        violation(file, lineNo, `FROM 镜像未固定 digest: ${image}`),
      );
    }
    if (alias) stages.add(alias.toLowerCase());
  });

  return violations;
}

/**
 * 检查 docker-compose 文件的服务镜像
 *
 * 同服务内存在 `build:` 时视为本地构建镜像，不要求 digest；
 * 其余 `image:` 必须带 digest。
 *
 * @param {string} source - compose 文件内容
 * @param {string} file - 仓库相对路径
 * @returns {{ file: string, line: number, message: string }[]} 违规列表
 */
export function checkComposeSource(source, file) {
  const violations = [];
  const lines = source.split(/\r?\n/);
  /** 服务名 → 是否本地构建与镜像引用 */
  const services = new Map();

  let inServices = false;
  let serviceIndent = null;
  let current = null;

  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;

    const indent = raw.length - raw.trimStart().length;
    if (!inServices) {
      if (/^services:\s*$/.test(raw)) {
        inServices = true;
        serviceIndent = null;
        current = null;
      }
      return;
    }

    if (indent === 0) {
      inServices = false;
      current = null;
      return;
    }
    if (serviceIndent === null) serviceIndent = indent;

    if (indent === serviceIndent) {
      const matched = trimmed.match(/^([A-Za-z0-9_.-]+):\s*$/);
      current = matched ? matched[1] : null;
      if (current) {
        services.set(current, { hasBuild: false, images: [] });
      }
      return;
    }
    if (!current || indent <= serviceIndent) return;

    const service = services.get(current);
    if (/^build:\s*/.test(trimmed)) service.hasBuild = true;

    const image = trimmed.match(
      /^image:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/,
    );
    if (image) service.images.push({ line: lineNo, value: image[1] });
  });

  for (const [name, service] of services) {
    if (service.hasBuild) continue;
    for (const image of service.images) {
      if (!DIGEST_RE.test(image.value)) {
        violations.push(
          violation(
            file,
            image.line,
            `compose 服务 ${name} 的镜像未固定 digest: ${image.value}`,
          ),
        );
      }
    }
  }

  return violations;
}

/**
 * 检查 shell 脚本中的镜像变量（`PG_IMAGE=...` / `REDIS_IMAGE=...`）
 *
 * @param {string} source - shell 脚本内容
 * @param {string} file - 仓库相对路径
 * @returns {{ file: string, line: number, message: string }[]} 违规列表
 */
export function checkShellScriptSource(source, file) {
  const violations = [];
  source.split(/\r?\n/).forEach((raw, index) => {
    const matched = raw.match(
      /^\s*([A-Z][A-Z0-9_]*_IMAGE)=["']?([^"'\s#]+)["']?\s*(?:#.*)?$/,
    );
    if (!matched) return;
    if (!DIGEST_RE.test(matched[2])) {
      violations.push(
        violation(
          file,
          index + 1,
          `镜像变量 ${matched[1]} 未固定 digest: ${matched[2]}`,
        ),
      );
    }
  });
  return violations;
}

/**
 * 扫描仓库内所有需要固定供应链引用的文件
 *
 * @param {string} [root] - 仓库根目录
 * @returns {{ file: string, line: number, message: string }[]} 违规列表
 */
export function findPinningViolations(root = repoRoot()) {
  const violations = [];

  const workflowDir = path.join(root, ".github", "workflows");
  const workflowFiles = fs.existsSync(workflowDir)
    ? fs
        .readdirSync(workflowDir)
        .filter((name) => /\.ya?ml$/i.test(name))
        .sort()
    : [];
  if (workflowFiles.length === 0) {
    violations.push(violation(".github/workflows", 0, "未找到工作流文件"));
  }
  for (const name of workflowFiles) {
    violations.push(
      ...checkWorkflowSource(
        fs.readFileSync(path.join(workflowDir, name), "utf8"),
        `.github/workflows/${name}`,
      ),
    );
  }

  const dockerDir = path.join(root, "docker");
  const dockerfiles = fs.existsSync(dockerDir)
    ? fs
        .readdirSync(dockerDir)
        .filter((name) => name.startsWith("Dockerfile"))
        .sort()
    : [];
  if (dockerfiles.length === 0) {
    violations.push(violation("docker", 0, "未找到 Dockerfile"));
  }
  for (const name of dockerfiles) {
    violations.push(
      ...checkDockerfileSource(
        fs.readFileSync(path.join(dockerDir, name), "utf8"),
        `docker/${name}`,
      ),
    );
  }

  const composeFiles = fs
    .readdirSync(root)
    .filter((name) => /^docker-compose.*\.ya?ml$/i.test(name))
    .sort();
  if (composeFiles.length === 0) {
    violations.push(violation(".", 0, "未找到 docker-compose 文件"));
  }
  for (const name of composeFiles) {
    violations.push(
      ...checkComposeSource(
        fs.readFileSync(path.join(root, name), "utf8"),
        name,
      ),
    );
  }

  const scriptsDir = path.join(root, "scripts");
  const shellFiles = fs.existsSync(scriptsDir)
    ? fs
        .readdirSync(scriptsDir)
        .filter((name) => name.endsWith(".sh"))
        .sort()
    : [];
  for (const name of shellFiles) {
    violations.push(
      ...checkShellScriptSource(
        fs.readFileSync(path.join(scriptsDir, name), "utf8"),
        `scripts/${name}`,
      ),
    );
  }

  return violations;
}

if (isMainModule(import.meta.url)) {
  const violations = findPinningViolations();
  if (violations.length > 0) {
    for (const item of violations) {
      process.stderr.write(`${item.file}:${item.line} ${item.message}\n`);
    }
    process.exit(1);
  }
  console.log("✔ 供应链引用已固定（Actions SHA / 容器镜像 digest）");
}
