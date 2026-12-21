#!/usr/bin/env node
/**
 * @file 发布镜像 tag 保留清理（默认 dry-run，需 --apply 才真正删除）
 *
 * 背景（issue #357）：发布不再只依赖本地 `latest`，每次发布用显式 `IMAGE_TAG`
 * 构建 api/web/migrate/seed 四个镜像。旧 tag 越积越多，需要固定保留约定：
 * 每个仓库保留最近 N 个发布 tag（默认 3），确保上一版镜像随时可回滚。
 *
 * 用法：
 *   pnpm docker:prune                  # dry-run：只列出将清理的旧 tag
 *   pnpm docker:prune -- --apply       # 真正执行 docker image rm（不带 -f）
 *   pnpm docker:prune -- --keep 5      # 调整每个仓库保留数量（也可设 IMAGE_RETENTION_KEEP）
 *
 * 安全约束：
 * - 只处理四个本地构建镜像仓库（RELEASE_REPOSITORIES）中符合发布 tag 规则
 *   （短 SHA / YYYYMMDD-短 SHA）的 tag；`latest`、smoke、verify 等临时 tag 不碰。
 * - 仍被任何容器（运行中或已停止）引用的镜像 ID 直接跳过并报告，绝不强制删除。
 * - 同一镜像被多个 tag 引用时按 tag 逐个 `docker image rm`，只去掉旧 tag。
 * - 仅在发布后验证通过、确认不需要再回滚到更早版本后执行（见发布 runbook）。
 */
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

import { isMainModule } from "./lib/repo.mjs";
import {
  assertKeepCount,
  DEFAULT_KEEP_TAGS,
  RELEASE_REPOSITORIES,
  RELEASE_TAG_PATTERN,
  selectTagsToPrune,
} from "./lib/docker-image-tags.mjs";

const USAGE = `用法: node scripts/docker-image-retention.mjs [选项]

  --apply           真正删除旧 tag（默认只 dry-run 打印）
  --keep <N>        每个仓库保留最近 N 个发布 tag（默认 ${DEFAULT_KEEP_TAGS}，或 IMAGE_RETENTION_KEEP）
  --dry-run         显式指定 dry-run（默认行为）
  -h, --help        显示本帮助

只清理 ${RELEASE_REPOSITORIES.join(" / ")} 中匹配 ${RELEASE_TAG_PATTERN} 的旧 tag。`;

/**
 * 调用 docker CLI 并返回标准输出
 *
 * @param {string[]} args - docker 参数
 * @returns {string} 标准输出
 */
function docker(args) {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail =
      error && typeof error === "object" && "stderr" in error
        ? String(error.stderr).trim()
        : String(error);
    throw new Error(`docker ${args[0] ?? ""} 失败：${detail || "未知错误"}`);
  }
}

/**
 * 采集四个本地构建仓库的镜像 tag、镜像 ID 与创建时间
 *
 * @returns {{ repository: string, tag: string, id: string, createdAt: number }[]} 镜像列表
 */
function loadLocalImages() {
  const listed = docker([
    "image",
    "ls",
    "--no-trunc",
    "--format",
    "{{json .}}",
  ]);
  const images = [];
  const createdById = new Map();
  for (const line of listed.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      throw new Error(`无法解析 docker image ls 输出：${trimmed}`);
    }
    if (!RELEASE_REPOSITORIES.includes(row.Repository)) continue;
    // 同一镜像 ID 的创建时间只查询一次
    if (!createdById.has(row.ID)) {
      const created = docker([
        "image",
        "inspect",
        "--format",
        "{{.Created}}",
        row.ID,
      ]).trim();
      const epoch = Date.parse(created);
      if (!Number.isFinite(epoch)) {
        throw new Error(`无法解析镜像创建时间：${created}`);
      }
      createdById.set(row.ID, epoch);
    }
    images.push({
      repository: row.Repository,
      tag: row.Tag,
      id: row.ID,
      createdAt: createdById.get(row.ID),
    });
  }
  return images;
}

/**
 * 采集仍被任意容器（含已停止）引用的镜像 ID
 *
 * @returns {Set<string>} 在用镜像 ID 集合
 */
function loadInUseImageIds() {
  const ids = docker(["ps", "-aq"]).split("\n").map((line) => line.trim());
  const inUse = new Set();
  for (const containerId of ids) {
    if (!containerId) continue;
    const imageId = docker([
      "container",
      "inspect",
      "--format",
      "{{.Image}}",
      containerId,
    ]).trim();
    if (imageId) inUse.add(imageId);
  }
  return inUse;
}

/**
 * 解析命令行参数
 *
 * @param {string[]} argv - 不含 node/脚本路径的参数
 * @returns {{ apply: boolean, keep: number, help: boolean }} 解析结果
 */
function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      keep: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
  });
  if (values.help) return { apply: false, keep: DEFAULT_KEEP_TAGS, help: true };
  const keep = assertKeepCount(
    values.keep ?? process.env.IMAGE_RETENTION_KEEP ?? DEFAULT_KEEP_TAGS,
  );
  return { apply: Boolean(values.apply), keep, help: false };
}

/**
 * 主流程
 *
 * @param {string[]} argv - 命令行参数
 * @returns {number} 进程退出码
 */
function main(argv) {
  let options;
  try {
    options = parseCli(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  let images;
  let inUseIds;
  try {
    images = loadLocalImages();
    inUseIds = loadInUseImageIds();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    return 1;
  }

  const { prune, kept, skippedInUse } = selectTagsToPrune(images, {
    keep: options.keep,
    protectedImageIds: inUseIds,
  });

  const mode = options.apply ? "apply" : "dry-run";
  const describe = (image) => `${image.repository}:${image.tag}`;
  process.stdout.write(
    `[${mode}] 每个仓库保留最近 ${options.keep} 个发布 tag：保留 ${kept.length} 个` +
      `${kept.length > 0 ? `（${kept.map(describe).join("、")}）` : ""}\n`,
  );
  if (skippedInUse.length > 0) {
    process.stdout.write(
      `[${mode}] 仍在被容器使用，跳过 ${skippedInUse.length} 个：${skippedInUse.map(describe).join("、")}\n`,
    );
  }
  if (prune.length === 0) {
    process.stdout.write(`[${mode}] 没有需要清理的旧发布 tag\n`);
    return 0;
  }

  if (!options.apply) {
    process.stdout.write(
      `[dry-run] 将清理 ${prune.length} 个旧 tag：${prune.map(describe).join("、")}\n` +
        "[dry-run] 确认后加 --apply 执行 docker image rm（不带 -f）\n",
    );
    return 0;
  }

  let failures = 0;
  for (const image of prune) {
    const ref = describe(image);
    try {
      docker(["image", "rm", ref]);
      process.stdout.write(`已删除旧 tag：${ref}\n`);
    } catch (error) {
      failures += 1;
      process.stderr.write(
        `删除失败：${ref}：${error instanceof Error ? error.message : error}\n`,
      );
    }
  }
  return failures > 0 ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

export { main, parseCli };
