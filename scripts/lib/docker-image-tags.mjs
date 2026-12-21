/**
 * @file 发布镜像 tag 保留策略（纯逻辑，便于单测）
 *
 * 约定（issue #357，见 docs/database/release-runbook.md）：
 * - `uniplate-admin-*` 等四个本地构建镜像共用同一个 `IMAGE_TAG`，由 compose 的
 *   `IMAGE_TAG` 变量注入；发布 tag 取干净提交的短 SHA（7–40 位小写十六进制），
 *   也允许 `<YYYYMMDD>-<短 SHA>` 形式（staging 与生产共用 daemon 时区分用）。
 * - 每个仓库只保留最近 N 个发布 tag（默认 3），按镜像创建时间倒序；`latest`、
 *   smoke 等非发布 tag 不参与清理，仍被任何容器引用的镜像 ID 一律跳过。
 * - 本模块不调用 Docker：CLI 负责采集数据，这里只做可单测的筛选。
 */

/** 与 docker-compose.prod.yml 中四个本地构建服务的镜像仓库名保持一致 */
export const RELEASE_REPOSITORIES = [
  "uniplate-admin-api",
  "uniplate-admin-api-migrate",
  "uniplate-admin-api-seed",
  "uniplate-admin-web",
];

/** 默认每个仓库保留的发布 tag 数（当前版 + 最近两版可回滚） */
export const DEFAULT_KEEP_TAGS = 3;

/** 发布 tag：短 SHA，或 `<YYYYMMDD>-<短 SHA>` */
export const RELEASE_TAG_PATTERN = /^(?:\d{8}-)?[0-9a-f]{7,40}$/;

/**
 * 校验保留数量
 *
 * @param {number | string} value - 期望保留的 tag 数
 * @returns {number} 合法的正整数
 */
export function assertKeepCount(value) {
  const keep =
    typeof value === "string" && /^[0-9]+$/.test(value.trim())
      ? Number(value.trim())
      : value;
  if (typeof keep !== "number" || !Number.isInteger(keep) || keep < 1) {
    throw new Error(`保留 tag 数必须是正整数：${String(value)}`);
  }
  return keep;
}

/**
 * 把 createdAt 统一成毫秒时间戳
 *
 * @param {number | string | Date} value - 创建时间（毫秒、ISO 字符串或 Date）
 * @returns {number} 毫秒时间戳
 */
function toEpochMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`无法解析镜像创建时间：${String(value)}`);
  }
  return parsed;
}

/**
 * 按仓库计算待清理的旧发布 tag
 *
 * 规则：每个仓库的发布 tag 按创建时间从新到旧排序，前 `keep` 个保留；
 * 其余 tag 中，镜像 ID 仍在 `protectedImageIds` 里的跳过（留给运维确认），
 * 剩下的作为待清理项返回。同一时间戳按 tag 名称倒序，保证结果稳定。
 *
 * @param {{ repository: string, tag: string, id: string, createdAt: number | string | Date }[]} images - 本地镜像列表
 * @param {{ keep?: number | string, protectedImageIds?: Iterable<string>, repositories?: string[] }} [options] - 保留数量与在用镜像
 * @returns {{ prune: object[], kept: object[], skippedInUse: object[] }} 待清理 / 保留 / 因在用跳过
 */
export function selectTagsToPrune(images, options = {}) {
  const keep = assertKeepCount(options.keep ?? DEFAULT_KEEP_TAGS);
  const repositories = new Set(
    options.repositories ?? RELEASE_REPOSITORIES,
  );
  const protectedIds = new Set(options.protectedImageIds ?? []);
  const byRepository = new Map();

  for (const image of images) {
    if (!repositories.has(image.repository)) continue;
    if (!RELEASE_TAG_PATTERN.test(image.tag)) continue;
    const list = byRepository.get(image.repository) ?? [];
    list.push(image);
    byRepository.set(image.repository, list);
  }

  const prune = [];
  const kept = [];
  const skippedInUse = [];

  for (const list of byRepository.values()) {
    list.sort((a, b) => {
      const diff = toEpochMs(b.createdAt) - toEpochMs(a.createdAt);
      return diff !== 0 ? diff : b.tag.localeCompare(a.tag);
    });
    for (const [index, image] of list.entries()) {
      if (index < keep) kept.push(image);
      else if (protectedIds.has(image.id)) skippedInUse.push(image);
      else prune.push(image);
    }
  }

  // 输出顺序固定，便于日志与测试断言
  const byRepositoryAndTag = (a, b) =>
    a.repository.localeCompare(b.repository) || a.tag.localeCompare(b.tag);
  prune.sort(byRepositoryAndTag);
  kept.sort(byRepositoryAndTag);
  skippedInUse.sort(byRepositoryAndTag);
  return { prune, kept, skippedInUse };
}
