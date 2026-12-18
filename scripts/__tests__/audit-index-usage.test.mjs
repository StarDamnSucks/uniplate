/**
 * @file 索引使用审计报告的单测
 *
 * 只测与数据库无关的纯函数；SQL 采集部分由本地库手工验证。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyIndexUsage,
  DEFAULT_AUDIT_TABLES,
  formatBytes,
  formatTimestamp,
  parseAuditArgs,
  renderIndexReport,
} from "../../packages/database/scripts/lib/index-usage-report.mjs";

test("parseAuditArgs：默认审计四张系统表", () => {
  const options = parseAuditArgs([]);
  assert.deepEqual(options.tables, DEFAULT_AUDIT_TABLES);
  assert.equal(options.json, false);
  assert.equal(options.trgmOnly, false);
  assert.equal(options.statementLimit, 20);
});

test("parseAuditArgs：解析 --table/--json/--trgm/--statement-limit", () => {
  const options = parseAuditArgs([
    "--table",
    "sys_operation_log,sys_login_info",
    "--table=sys_user",
    "--json",
    "--trgm",
    "--statement-limit",
    "5",
  ]);
  assert.deepEqual(options.tables, [
    "sys_operation_log",
    "sys_login_info",
    "sys_user",
  ]);
  assert.equal(options.json, true);
  assert.equal(options.trgmOnly, true);
  assert.equal(options.statementLimit, 5);
});

test("parseAuditArgs：拒绝非法表名与未知参数", () => {
  assert.throws(
    () => parseAuditArgs(["--table", "sys_user; DROP TABLE x"]),
    /非法表名/,
  );
  assert.throws(() => parseAuditArgs(["--table"]), /需要一个表名/);
  assert.throws(() => parseAuditArgs(["--nope"]), /未知参数/);
  assert.throws(() => parseAuditArgs(["--statement-limit", "0"]), /正整数/);
});

test("formatBytes：二进制进位与非法值", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1024), "1.0 kB");
  assert.equal(formatBytes(11 * 1024 * 1024), "11.0 MB");
  assert.equal(formatBytes(-1), "-");
  assert.equal(formatBytes(Number.NaN), "-");
});

test("classifyIndexUsage：零命中/低/正常", () => {
  assert.match(classifyIndexUsage(0), /零命中/);
  assert.equal(classifyIndexUsage(3), "低");
  assert.match(classifyIndexUsage(42), /使用/);
});

test("formatTimestamp：空值显示从未，日期按 UTC 稳定输出", () => {
  assert.equal(formatTimestamp(null), "从未");
  assert.equal(
    formatTimestamp(new Date("2026-12-18T12:34:56Z")),
    "2026-12-18 12:34:56 UTC",
  );
});

test("renderIndexReport：渲染索引、表访问与语句", () => {
  const report = renderIndexReport({
    indexes: [
      {
        table_name: "sys_operation_log",
        index_name: "sys_operation_log_username_trgm_idx",
        idx_scan: 0n,
        idx_tup_read: 0n,
        idx_tup_fetch: 0n,
        size_bytes: 11n * 1024n * 1024n,
        last_idx_scan: null,
      },
      {
        table_name: "sys_operation_log",
        index_name: "sys_operation_log_time_id_idx",
        idx_scan: 120n,
        idx_tup_read: 2400n,
        idx_tup_fetch: 2380n,
        size_bytes: 14n * 1024n * 1024n,
        last_idx_scan: new Date("2026-12-18T01:00:00Z"),
      },
    ],
    tables: [
      {
        relname: "sys_operation_log",
        n_live_tup: 300000n,
        seq_scan: 8n,
        idx_scan: 120n,
        n_tup_ins: 300000n,
        n_tup_upd: 0n,
        n_tup_del: 0n,
      },
    ],
    statements: [
      {
        calls: 12n,
        rows: 1346n,
        mean_ms: 13.5,
        total_ms: 162,
        query: "SELECT count(*) FROM sys_login_info WHERE ip_address ILIKE $1",
      },
    ],
    generatedAt: new Date("2026-12-18T13:00:00Z"),
  });

  assert.match(report, /sys_operation_log_username_trgm_idx/);
  assert.match(report, /⚠ 零命中/);
  assert.match(report, /✓ 使用/);
  assert.match(report, /11\.0 MB/);
  assert.match(report, /300,000/);
  assert.match(report, /pg_stat_statements/);
  assert.match(report, /sys_login_info WHERE ip_address/);
  assert.match(report, /## 零命中索引/);
  assert.match(report, /`sys_operation_log_username_trgm_idx`/);
});

test("renderIndexReport：pg_stat_statements 不可用时明确提示", () => {
  const report = renderIndexReport({ indexes: [], statements: null });
  assert.match(report, /不可用/);
  assert.match(report, /#186/);
  assert.match(report, /无。/);
});
