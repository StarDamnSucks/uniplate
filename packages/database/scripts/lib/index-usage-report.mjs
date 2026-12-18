/**
 * @file 索引使用审计的参数解析与报告渲染
 *
 * 与数据库访问分离，便于用 `node --test` 单测；CLI 见同目录的
 * `../audit-index-usage.mjs`。
 */

/** 默认审计表：写入最热、索引最多的系统表 */
export const DEFAULT_AUDIT_TABLES = [
  "sys_operation_log",
  "sys_login_info",
  "sys_user",
  "sys_role",
];

/** 表名白名单：只允许小写标识符，最终会拼进 SQL 的 IN 列表 */
const TABLE_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * 解析索引审计 CLI 参数
 *
 * @param {string[]} argv - 不含 node 与脚本名的参数
 * @returns {{ tables: string[], json: boolean, trgmOnly: boolean, statementLimit: number }}
 * @throws {Error} 参数缺失、表名非法或出现未知参数
 */
export function parseAuditArgs(argv = []) {
  const options = {
    tables: [...DEFAULT_AUDIT_TABLES],
    json: false,
    trgmOnly: false,
    statementLimit: 20,
  };
  /** 显式传入 --table 后覆盖默认表；重复传入取并集 */
  let explicitTables = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      options.json = true;
    } else if (arg === "--trgm") {
      options.trgmOnly = true;
    } else if (arg === "--table" || arg.startsWith("--table=")) {
      const value = arg === "--table" ? argv[(i += 1)] : arg.slice("--table=".length);
      if (!value) throw new Error("--table 需要一个表名");
      const names = value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      if (names.length === 0) throw new Error("--table 需要一个表名");
      for (const name of names) {
        if (!TABLE_NAME_PATTERN.test(name)) {
          throw new Error(`非法表名: ${name}`);
        }
      }
      explicitTables = [...(explicitTables ?? []), ...names];
    } else if (
      arg === "--statement-limit" ||
      arg.startsWith("--statement-limit=")
    ) {
      const value =
        arg === "--statement-limit"
          ? argv[(i += 1)]
          : arg.slice("--statement-limit=".length);
      const limit = Number(value);
      if (!Number.isInteger(limit) || limit <= 0) {
        throw new Error("--statement-limit 需要正整数");
      }
      options.statementLimit = limit;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  if (explicitTables) options.tables = [...new Set(explicitTables)];
  return options;
}

/**
 * 字节数转可读单位（二进制进位）
 *
 * @param {number|bigint} bytes - 字节数
 * @returns {string} 如 `11.0 MB`；非法值返回 `-`
 */
export function formatBytes(bytes) {
  const units = ["B", "kB", "MB", "GB", "TB"];
  const numeric = Number(bytes);
  if (!Number.isFinite(numeric) || numeric < 0) return "-";
  let value = numeric;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * 数字加千分位
 *
 * 固定 en-US，避免不同环境的 locale 让输出（和测试）漂移。
 *
 * @param {number|bigint} value - 计数值
 * @returns {string}
 */
export function formatCount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "-";
  return numeric.toLocaleString("en-US");
}

/**
 * 时间值转稳定字符串
 *
 * @param {Date|string|null|undefined} value - 数据库时间
 * @returns {string} `YYYY-MM-DD HH:mm:ss`（UTC）或 `从未`
 */
export function formatTimestamp(value) {
  if (!value) return "从未";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "从未";
  return date.toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

/**
 * 索引的单行判定
 *
 * 只做粗分级：0 命中在有足够观察窗口和代码依据时才是「空转」，
 * 报告里用问号提醒复核，而不是直接下结论。
 *
 * @param {number|bigint} idxScan - 索引扫描次数
 * @returns {string}
 */
export function classifyIndexUsage(idxScan) {
  const scans = Number(idxScan);
  if (scans === 0) return "⚠ 零命中";
  if (scans < 10) return "低";
  return "✓ 使用";
}

/**
 * 渲染 Markdown 审计报告
 *
 * @param {{
 *   indexes: Array<Record<string, unknown>>,
 *   tables?: Array<Record<string, unknown>>,
 *   statements: Array<Record<string, unknown>> | null,
 *   generatedAt?: Date,
 *   trgmOnly?: boolean,
 * }} input - 由 CLI 采集的原始行
 * @returns {string}
 */
export function renderIndexReport({
  indexes,
  tables = [],
  statements,
  generatedAt = new Date(),
  trgmOnly = false,
}) {
  const lines = [
    "# 索引使用审计",
    "",
    `- 生成时间：${formatTimestamp(generatedAt)}`,
    `- 范围：${trgmOnly ? "仅 pg_trgm GIN 索引" : "所选表的全部索引"}`,
    "- 数据来源：`pg_stat_user_indexes`（自统计重置或实例启动以来的累计值）",
    "",
    "> 低流量环境下 0 命中不能单独作为删除依据：先对照代码里的查询路径，",
    "> 再用足够的观察窗口和生产数据复核。",
    "",
    "## 索引统计",
    "",
    "| 表 | 索引 | 扫描 | 读元组 | 回表元组 | 大小 | 最近扫描 | 判定 |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];

  for (const row of indexes) {
    lines.push(
      `| ${row.table_name} | ${row.index_name} | ${formatCount(row.idx_scan)} | ` +
        `${formatCount(row.idx_tup_read)} | ${formatCount(row.idx_tup_fetch)} | ` +
        `${formatBytes(row.size_bytes)} | ${formatTimestamp(row.last_idx_scan)} | ` +
        `${classifyIndexUsage(row.idx_scan)} |`,
    );
  }
  if (indexes.length === 0) lines.push("| - | - | - | - | - | - | - | - |");

  if (tables.length > 0) {
    lines.push(
      "",
      "## 表访问",
      "",
      "| 表 | 活跃行数 | 顺序扫描 | 索引扫描 | 插入 | 更新 | 删除 |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const row of tables) {
      lines.push(
        `| ${row.relname} | ${formatCount(row.n_live_tup)} | ${formatCount(row.seq_scan)} | ` +
          `${formatCount(row.idx_scan)} | ${formatCount(row.n_tup_ins)} | ` +
          `${formatCount(row.n_tup_upd)} | ${formatCount(row.n_tup_del)} |`,
      );
    }
  }

  lines.push("", "## pg_stat_statements", "");
  if (statements === null) {
    lines.push(
      "不可用（未安装或未 preload）。按 issue #186 启用后再在真实流量下复核。",
    );
  } else if (statements.length === 0) {
    lines.push("没有命中日志表的语句。");
  } else {
    lines.push(
      "| 调用 | 平均 ms | 总 ms | 行数 | 语句 |",
      "| ---: | ---: | ---: | ---: | --- |",
    );
    for (const row of statements) {
      const query = String(row.query ?? "")
        .replaceAll("|", "\\|")
        .slice(0, 160);
      lines.push(
        `| ${formatCount(row.calls)} | ${row.mean_ms} | ${row.total_ms} | ` +
          `${formatCount(row.rows)} | \`${query}\` |`,
      );
    }
  }

  const idle = indexes.filter((row) => Number(row.idx_scan) === 0);
  lines.push("", "## 零命中索引", "");
  if (idle.length === 0) lines.push("无。");
  else {
    for (const row of idle) lines.push(`- \`${row.index_name}\`（${row.table_name}）`);
  }

  return `${lines.join("\n")}\n`;
}
