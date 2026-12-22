/**
 * @file 监控参考资产完整性检查
 *
 * issue #356 的交付物是可直接接入的 Prometheus 配置、告警规则与 Grafana 面板。
 * 这里守住三类容易静默失效的约定：
 *  1. prometheus.yml 引用的规则文件都真实存在，且健康探测使用主动探测；
 *  2. 告警规则覆盖验收清单，且每条规则都有 severity 与 annotations；
 *  3. Grafana dashboard JSON 结构合法、面板 id 不重复、查询均绑定数据源变量。
 *
 * promtool 的语法校验仍在 CI/本地用容器执行（见 docker/monitoring/README.md），
 * 单测不依赖 Docker 或额外 npm 包。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const MONITORING_DIR = path.join(ROOT, "docker", "monitoring");
const PROMETHEUS_DIR = path.join(MONITORING_DIR, "prometheus");
const GRAFANA_DIR = path.join(MONITORING_DIR, "grafana");
const README = path.join(ROOT, "README.md");

const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");

const RULE_FILES = fs
  .readdirSync(PROMETHEUS_DIR)
  .filter((name) => name.endsWith("-alerts.yml"))
  .sort();
const ALERT_NAMES = new Set();
for (const file of RULE_FILES) {
  const source = read(PROMETHEUS_DIR, file);
  for (const match of source.matchAll(/^\s*- alert:\s*([A-Za-z0-9_]+)\s*$/gm)) {
    ALERT_NAMES.add(match[1]);
  }
}

const DASHBOARDS = fs
  .readdirSync(GRAFANA_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();

test("Prometheus 抓取示例包含 API 抓取与主动健康探测，且规则文件都存在", () => {
  const config = read(PROMETHEUS_DIR, "prometheus.yml");

  assert.match(config, /job_name:\s*uniplate-api/);
  assert.match(config, /metrics_path:\s*\/metrics/);
  assert.match(config, /credentials_file:/);
  assert.match(config, /job_name:\s*uniplate-health/);
  assert.match(config, /metrics_path:\s*\/probe/);
  assert.match(config, /\/health\/ready/);
  assert.match(config, /blackbox-exporter:9115/);

  const ruleBlock =
    config.match(/^rule_files:\s*\n((?:[ \t]+-.*\n?)+)/m)?.[1] ?? "";
  const referenced = [...ruleBlock.matchAll(/\/etc\/prometheus\/rules\/([^"'\s]+)/g)]
    .map((match) => match[1])
    .sort();
  assert.ok(referenced.length > 0, "prometheus.yml 必须引用规则文件");
  for (const file of referenced) {
    assert.ok(
      fs.existsSync(path.join(PROMETHEUS_DIR, file)),
      `规则文件不存在: ${file}`,
    );
  }
  assert.deepEqual(referenced, RULE_FILES, "规则文件应与仓库内 *-alerts.yml 保持一致");
});

test("告警规则覆盖 issue #356 验收清单中的全部信号", () => {
  const required = [
    "UniplateApiHigh5xxRatio",
    "UniplateApiHighP95Latency",
    "UniplateOperationLogLost",
    "UniplateOperationLogDeadLetter",
    "UniplateThrottlerFallbackActive",
    "UniplateApiHealthProbeFailing",
    "UniplateLogArchiveCronStale",
    "UniplateDbBackupCronMissed",
  ];
  for (const name of required) {
    assert.ok(ALERT_NAMES.has(name), `缺少告警规则: ${name}`);
  }

  const rules = RULE_FILES.map((file) => read(PROMETHEUS_DIR, file)).join("\n");
  assert.match(rules, /http_requests_total\{[^}]*status=~"5\.\."/);
  assert.match(rules, /histogram_quantile\(\s*0\.95/);
  assert.match(rules, /operation_log_lost_total/);
  assert.match(rules, /operation_log_dead_letter_total/);
  assert.match(rules, /http_throttler_fallback_active/);
  assert.match(rules, /probe_success/);
  assert.match(rules, /log_archive_last_success_timestamp_seconds/);
  assert.match(rules, /uniplate_db_backup_last_success_timestamp_seconds/);
});

test("每条告警规则都有 expr、severity 与 annotations", () => {
  for (const file of RULE_FILES) {
    const blocks = read(PROMETHEUS_DIR, file)
      .split(/\n\s*- alert:\s*/)
      .slice(1);
    assert.ok(blocks.length > 0, `${file} 至少应有一条告警规则`);
    for (const block of blocks) {
      const name = block.match(/^([A-Za-z0-9_]+)/)?.[1] ?? file;
      assert.match(
        block,
        /\n\s+severity:\s*(warning|critical)\s*$/m,
        `${name} 缺少合法的 severity`,
      );
      assert.match(
        block,
        /\n\s+annotations:\s*$/m,
        `${name} 缺少 annotations`,
      );
      assert.match(block, /\n\s+expr:\s*(?:\||\S)/, `${name} 缺少 expr`);
    }
  }
});

test("监控 README 写明阈值需按流量调整，并列出全部告警规则", () => {
  const readme = read(MONITORING_DIR, "README.md");
  assert.match(readme, /阈值[^\n]*起始值/);
  assert.match(readme, /(按|结合)[^\n]*(流量|SLO)[^\n]*调整|调整[^\n]*(流量|SLO)/);
  for (const name of ALERT_NAMES) {
    assert.ok(readme.includes(name), `监控 README 未列出告警规则 ${name}`);
  }
});

test("Grafana dashboard JSON 结构合法，面板 id 不重复且查询绑定变量数据源", () => {
  assert.ok(DASHBOARDS.length >= 2, "应同时提供主面板与 Redis 专用面板");
  const uids = new Set();

  for (const file of DASHBOARDS) {
    const dashboard = JSON.parse(read(GRAFANA_DIR, file));
    assert.equal(dashboard.id, null, `${file} 的 id 应为 null 以便导入`);
    assert.ok(dashboard.uid, `${file} 缺少 uid`);
    assert.ok(!uids.has(dashboard.uid), `dashboard uid 重复: ${dashboard.uid}`);
    uids.add(dashboard.uid);
    assert.ok(dashboard.title, `${file} 缺少 title`);
    assert.ok(Array.isArray(dashboard.panels), `${file} 缺少 panels`);

    const datasourceVar = dashboard.templating?.list?.find(
      (item) => item.name === "DS_PROMETHEUS",
    );
    assert.equal(
      datasourceVar?.type,
      "datasource",
      `${file} 缺少 DS_PROMETHEUS 数据源变量`,
    );

    const ids = new Set();
    for (const panel of dashboard.panels) {
      assert.ok(Number.isInteger(panel.id), `${file} 面板 id 必须是整数`);
      assert.ok(!ids.has(panel.id), `${file} 面板 id 重复: ${panel.id}`);
      ids.add(panel.id);
      assert.ok(panel.title, `${file} 面板 ${panel.id} 缺少 title`);
      assert.ok(Array.isArray(panel.targets), `${file} 面板 ${panel.id} 缺少 targets`);

      const grid = panel.gridPos;
      assert.ok(
        grid && grid.w > 0 && grid.h > 0 && grid.x >= 0 && grid.x + grid.w <= 24,
        `${file} 面板 ${panel.id} 的 gridPos 超出 24 列`,
      );
      for (const target of panel.targets) {
        assert.ok(target.expr?.trim(), `${file} 面板 ${panel.id} 的查询为空`);
        assert.equal(
          target.datasource?.uid,
          "${DS_PROMETHEUS}",
          `${file} 面板 ${panel.id} 未绑定 DS_PROMETHEUS`,
        );
      }
    }
  }
});

test("Grafana 主面板包含 Web Vitals P75 面板，查询使用三个直方图", () => {
  const dashboard = JSON.parse(read(GRAFANA_DIR, "uniplate-dashboard.json"));
  const text = JSON.stringify(dashboard.panels);
  for (const metric of [
    "web_vitals_lcp_seconds_bucket",
    "web_vitals_inp_seconds_bucket",
    "web_vitals_cls_bucket",
  ]) {
    assert.ok(text.includes(metric), `主面板缺少 ${metric} 查询`);
  }
  for (const title of [
    "Web Vitals LCP P75（按页面）",
    "Web Vitals INP P75（按页面）",
    "Web Vitals CLS P75（按页面）",
  ]) {
    assert.ok(
      dashboard.panels.some((panel) => panel.title === title),
      `主面板缺少面板：${title}`,
    );
  }
});

test("根 README 的监控与告警一节链接到监控入口、抓取配置、规则与主面板", () => {
  const readme = read(README);
  const section = readme.match(/### 监控与告警([\s\S]*?)(?=\n### |\n## |$)/)?.[1];
  assert.ok(section, "README 缺少「监控与告警」一节");
  for (const link of [
    "docker/monitoring/README.md",
    "docker/monitoring/prometheus/prometheus.yml",
    "docker/monitoring/prometheus/api-alerts.yml",
    "docker/monitoring/grafana/uniplate-dashboard.json",
  ]) {
    assert.ok(section.includes(link), `README 监控章节缺少链接: ${link}`);
  }
});
