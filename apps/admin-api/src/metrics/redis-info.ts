/**
 * @file Redis INFO 解析与运行指标快照
 *
 * 把 `INFO` 的 `field:value` 文本与 `SLOWLOG LEN` 整理成 /metrics 需要的
 * 数值快照。只暴露白名单字段：INFO 里还有可执行路径、配置文件名、run_id
 * 等内部信息，不能原样作为指标标签输出。
 */

/** 解析后的 INFO 字段（保留原始字符串值） */
export type RedisInfo = Record<string, string>;

/**
 * Redis 运行指标快照
 *
 * 字段名与 Prometheus 指标一一对应，单位为字节、个或 0/1 状态。
 */
export interface RedisRuntimeSnapshot {
  /** 已用内存（字节） */
  usedMemoryBytes: number;
  /** 进程 RSS（字节），与 used_memory 的差值含 fork/COW 与碎片 */
  rssMemoryBytes: number;
  /** 历史峰值内存（字节） */
  peakMemoryBytes: number;
  /** maxmemory 上限（字节），0 表示未设置 */
  maxMemoryBytes: number;
  /** used_memory / maxmemory，未设置上限时为 0 */
  memoryUsedRatio: number;
  /** 内存碎片率（RSS / used_memory） */
  fragmentationRatio: number;
  /** 当前客户端连接数 */
  connectedClients: number;
  /** 因 maxclients 被拒绝的连接累计数 */
  rejectedConnections: number;
  /** 被淘汰的 key 累计数；noeviction 下应恒为 0 */
  evictedKeys: number;
  /** 命令错误回复累计数（含 OOM） */
  errorReplies: number;
  /** OOM 错误累计数（来自 Errorstats 的 errorstat_OOM） */
  oomErrors: number;
  /** 慢日志当前条数（SLOWLOG LEN，受 slowlog-max-len 截断） */
  slowlogLength: number;
  /** AOF 重写是否进行中（1=是） */
  aofRewriteInProgress: number;
  /** AOF 最近一次写盘状态（1=ok，0=err） */
  aofLastWriteStatus: number;
  /** RDB 最近一次 bgsave 状态（1=ok，0=err） */
  rdbLastBgsaveStatus: number;
  /** 最近一次 RDB bgsave 的 fork/COW 内存（字节） */
  rdbLastCowSizeBytes: number;
  /** 最近一次 AOF 重写的 fork/COW 内存（字节） */
  aofLastCowSizeBytes: number;
}

/**
 * 解析 Redis INFO 原始文本
 *
 * 只按第一个冒号切分：value 里可能还有冒号（`executable:/data/redis-server`、
 * IPv6 地址等）。注释行（`# Memory`）与空行被忽略。
 *
 * @param raw - INFO 命令返回的多行文本，LF 或 CRLF 均可
 * @returns 字段名到原始值的映射
 */
export function parseRedisInfo(raw: string): RedisInfo {
  const result: RedisInfo = {};
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    result[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return result;
}

/**
 * 读取数值字段
 *
 * @param info - 解析后的 INFO
 * @param field - 字段名
 * @returns 有限数值；字段缺失或不是数字时返回 0
 */
export function readRedisNumber(info: RedisInfo, field: string): number {
  const value = Number(info[field]);
  return Number.isFinite(value) ? value : 0;
}

/**
 * 读取 Errorstats 中的错误计数
 *
 * ERRORSTATS 的格式为 `errorstat_OOM:count=3`，同一个值里可能还有
 * 其它以逗号分隔的属性，因此只提取 `count=`。
 *
 * @param info - 解析后的 INFO
 * @param code - 错误码，如 OOM、ERR
 * @returns 累计计数；无记录时为 0
 */
export function readRedisErrorCount(info: RedisInfo, code: string): number {
  const raw = info[`errorstat_${code}`];
  const match = raw?.match(/(?:^|,)count=(\d+)/);
  return match ? Number(match[1]) : 0;
}

/**
 * 把 `ok` / `err` 状态字段转成 0/1
 *
 * 字段缺失时返回 1（未知不告警），只有明确的 err 才报 0。
 */
function readStatus(info: RedisInfo, field: string): number {
  return info[field] === "err" ? 0 : 1;
}

/**
 * 构建运行指标快照
 *
 * @param info - 解析后的 INFO（默认 section 集合已包含 memory/stats/persistence/errorstats）
 * @param slowlogLength - SLOWLOG LEN 的结果
 * @returns 供 Gauge 读取的快照
 */
export function buildRedisRuntimeSnapshot(
  info: RedisInfo,
  slowlogLength: number,
): RedisRuntimeSnapshot {
  const usedMemoryBytes = readRedisNumber(info, "used_memory");
  const maxMemoryBytes = readRedisNumber(info, "maxmemory");

  return {
    usedMemoryBytes,
    rssMemoryBytes: readRedisNumber(info, "used_memory_rss"),
    peakMemoryBytes: readRedisNumber(info, "used_memory_peak"),
    maxMemoryBytes,
    memoryUsedRatio: maxMemoryBytes > 0 ? usedMemoryBytes / maxMemoryBytes : 0,
    fragmentationRatio: readRedisNumber(info, "mem_fragmentation_ratio"),
    connectedClients: readRedisNumber(info, "connected_clients"),
    rejectedConnections: readRedisNumber(info, "rejected_connections"),
    evictedKeys: readRedisNumber(info, "evicted_keys"),
    errorReplies: readRedisNumber(info, "total_error_replies"),
    oomErrors: readRedisErrorCount(info, "OOM"),
    slowlogLength: Number.isFinite(slowlogLength) ? slowlogLength : 0,
    aofRewriteInProgress: readRedisNumber(info, "aof_rewrite_in_progress"),
    aofLastWriteStatus: readStatus(info, "aof_last_write_status"),
    rdbLastBgsaveStatus: readStatus(info, "rdb_last_bgsave_status"),
    rdbLastCowSizeBytes: readRedisNumber(info, "rdb_last_cow_size"),
    aofLastCowSizeBytes: readRedisNumber(info, "aof_last_cow_size"),
  };
}
