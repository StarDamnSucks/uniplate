/**
 * @file workspace catalog 契约单测
 *
 * 守住 issue #301：多个 workspace 包共用的外部依赖只在根 pnpm-workspace.yaml
 * 的 catalog 中声明版本，各 package.json 一律用 "catalog:" 引用，避免升级时
 * 逐处修改并产生同工具多版本。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const CATALOG_REFERENCE = "catalog:";

/**
 * 解析 pnpm-workspace.yaml 顶层的默认 catalog
 *
 * 项目里的 catalog 只包含「包名: 版本范围」的平铺条目，这里按两空格缩进解析，
 * 不引入额外 YAML 依赖；遇到无法识别的条目直接抛错，避免门禁静默漏检。
 *
 * @param {string} source - pnpm-workspace.yaml 内容
 * @returns {Record<string, string>} 包名到版本范围的映射
 */
export function parseCatalog(source) {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^catalog:\s*(?:#.*)?$/.test(line));
  if (start === -1) return {};

  const catalog = {};
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    // 下一个顶层字段（无缩进）表示 catalog 区块结束
    if (!/^\s/.test(line)) break;

    const matched = line.match(
      /^ {2}(?:"([^"]+)"|'([^']+)'|([^\s:#][^:]*?)):\s*(.+?)\s*$/,
    );
    if (!matched) {
      throw new Error(`无法解析 catalog 条目（第 ${index + 1} 行）：${line}`);
    }
    const name = (matched[1] ?? matched[2] ?? matched[3]).trim();
    let range = matched[4].replace(/\s+#.*$/, "").trim();
    if (
      (range.startsWith('"') && range.endsWith('"')) ||
      (range.startsWith("'") && range.endsWith("'"))
    ) {
      range = range.slice(1, -1);
    }
    if (!name || !range) {
      throw new Error(`catalog 条目缺少包名或版本范围（第 ${index + 1} 行）`);
    }
    catalog[name] = range;
  }
  return catalog;
}

/**
 * 收集根包与 apps/*、packages/* 下的 package.json
 *
 * @param {string} root - 仓库根目录
 * @returns {Array<{ file: string, pkg: object }>} 清单列表
 */
export function loadWorkspaceManifests(root = ROOT) {
  const files = ["package.json"];
  for (const base of ["apps", "packages"]) {
    const baseDir = path.join(root, base);
    if (!fs.existsSync(baseDir)) continue;
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = path.join(baseDir, entry.name, "package.json");
      if (fs.existsSync(manifest)) {
        files.push(
          path
            .relative(root, manifest)
            .split(path.sep)
            .join("/"),
        );
      }
    }
  }
  files.sort();
  return files.map((file) => ({
    file,
    pkg: JSON.parse(fs.readFileSync(path.join(root, file), "utf8")),
  }));
}

/**
 * 收集各清单中外部依赖的声明记录
 *
 * workspace: 协议指向内部包，不参与外部依赖版本统一。
 *
 * @param {Array<{ file: string, pkg: object }>} manifests - 清单列表
 * @returns {Map<string, Array<{ file: string, section: string, specifier: string }>>} 依赖使用记录
 */
function collectExternalDependencies(manifests) {
  const usages = new Map();
  for (const { file, pkg } of manifests) {
    for (const section of DEPENDENCY_SECTIONS) {
      const dependencies = pkg?.[section];
      if (!dependencies || typeof dependencies !== "object") continue;
      for (const [name, specifier] of Object.entries(dependencies)) {
        if (typeof specifier !== "string") continue;
        if (specifier.startsWith("workspace:")) continue;
        const records = usages.get(name) ?? [];
        records.push({ file, section, specifier });
        usages.set(name, records);
      }
    }
  }
  return usages;
}

/**
 * 找出违反 catalog 约定的条目
 *
 * 约定：
 * 1. 多个包声明同一外部依赖时，所有声明都必须为 "catalog:"；
 * 2. 所有 "catalog:" 引用都能在默认 catalog 中找到；
 * 3. catalog 只收录被至少两个包共享的依赖，不保留闲置条目。
 *
 * @param {Array<{ file: string, pkg: object }>} manifests - 清单列表
 * @param {Record<string, string>} catalog - 默认 catalog
 * @returns {string[]} 违规说明列表
 */
export function findCatalogViolations(manifests, catalog) {
  const usages = collectExternalDependencies(manifests);
  const violations = [];

  for (const [name, records] of usages) {
    const hasCatalogEntry = Object.prototype.hasOwnProperty.call(catalog, name);
    const isShared = records.length > 1;
    for (const record of records) {
      const usesCatalog = record.specifier === CATALOG_REFERENCE;
      if (usesCatalog && !hasCatalogEntry) {
        violations.push(
          `${record.file} 的 ${record.section}.${name} 引用了 catalog:，但 pnpm-workspace.yaml 未声明 ${name}`,
        );
      } else if (isShared && !usesCatalog) {
        violations.push(
          `${record.file} 的 ${record.section}.${name} 被多个包共享，必须使用 "catalog:"，当前为 ${record.specifier}`,
        );
      }
    }
  }

  for (const name of Object.keys(catalog)) {
    const records = usages.get(name) ?? [];
    if (records.length === 0) {
      violations.push(`catalog 中的 ${name} 未被任何 workspace 包使用`);
    } else if (records.length === 1) {
      violations.push(
        `catalog 中的 ${name} 只被 ${records[0].file} 使用，单个包的依赖应保留在 package.json`,
      );
    }
  }

  return violations;
}

test("共享外部依赖只在 catalog 声明版本，各包统一使用 catalog:", () => {
  const manifests = loadWorkspaceManifests();
  const catalog = parseCatalog(
    fs.readFileSync(path.join(ROOT, "pnpm-workspace.yaml"), "utf8"),
  );
  assert.ok(
    Object.keys(catalog).length > 0,
    "pnpm-workspace.yaml 应声明默认 catalog",
  );
  assert.deepEqual(
    findCatalogViolations(manifests, catalog),
    [],
    "共享依赖必须集中到默认 catalog，并用 catalog: 引用",
  );
});

test("多个包写死同一依赖版本会被检测", () => {
  const manifests = [
    {
      file: "package.json",
      pkg: { devDependencies: { typescript: "^6.0.3" } },
    },
    {
      file: "apps/admin-web/package.json",
      pkg: { devDependencies: { typescript: "^6.0.3" } },
    },
  ];
  const violations = findCatalogViolations(manifests, {
    typescript: "^6.0.3",
  });
  assert.equal(violations.length, 2);
  for (const violation of violations) {
    assert.match(violation, /typescript/);
    assert.match(violation, /必须使用 "catalog:"/);
  }
});

test("catalog: 引用缺失条目会被检测", () => {
  const manifests = [
    { file: "package.json", pkg: { dependencies: { zod: "catalog:" } } },
    {
      file: "packages/server-core/package.json",
      pkg: { dependencies: { zod: "catalog:" } },
    },
  ];
  const violations = findCatalogViolations(manifests, {});
  assert.equal(violations.length, 2);
  for (const violation of violations) {
    assert.match(violation, /zod/);
    assert.match(violation, /未声明 zod/);
  }
});

test("闲置或单包使用的 catalog 条目会被检测", () => {
  const manifests = [
    {
      file: "package.json",
      pkg: {
        dependencies: { zod: "catalog:" },
        devDependencies: { vite: "catalog:" },
      },
    },
    {
      file: "packages/server-core/package.json",
      pkg: { dependencies: { zod: "catalog:" } },
    },
  ];
  const violations = findCatalogViolations(manifests, {
    zod: "^4.6.7",
    vite: "^8.4.3",
    turbo: "^2.9.18",
  });
  assert.ok(
    violations.some(
      (violation) => violation.includes("vite") && violation.includes("只被"),
    ),
    "只被一个包使用的 catalog 条目应被报出",
  );
  assert.ok(
    violations.some(
      (violation) =>
        violation.includes("turbo") && violation.includes("未被任何"),
    ),
    "没有任何包使用的 catalog 条目应被报出",
  );
});

test("parseCatalog 支持带引号包名并忽略后续顶层字段", () => {
  const catalog = parseCatalog(
    [
      "packages:",
      '  - "apps/*"',
      "",
      "catalog:",
      '  "@scope/pkg": ^1.2.3',
      "  plain: 2.0.0",
      "",
      "engineStrict: true",
    ].join("\n"),
  );
  assert.deepEqual(catalog, {
    "@scope/pkg": "^1.2.3",
    plain: "2.0.0",
  });
});
