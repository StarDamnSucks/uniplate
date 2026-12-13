#!/usr/bin/env node
/**
 * @file 导入边界检查
 *
 * 1. 禁止 `@uniplate/{server-core,system-core}/src` 深路径导入。
 * 2. 禁止包内通过包名自引用。
 * 3. 禁止反向依赖（server-core → system-core/database；database → 运行时包）。
 * 4. 禁止前端 import 后端包。
 * 5. 禁止相对路径穿透到其他 workspace 包的 `src/`。
 * 6. 禁止已删除的 `@packages/*` 别名。
 *
 * 扫描面为空或预期目录缺失时 fail-closed。
 */
import { RULES, scanRepo } from "./lib/import-boundaries.mjs";
import { repoRoot } from "./lib/repo.mjs";

try {
  const violations = scanRepo(repoRoot());
  if (violations.length) {
    console.error(`✖ 发现 ${violations.length} 处导入边界违规：`);
    for (const violation of violations) {
      const reason = violation.reason ? ` — ${violation.reason}` : "";
      console.error(
        `  ${violation.file}:${violation.line} [${violation.rule}] ${violation.specifier}${reason}`,
      );
    }
    process.exit(1);
  }
  console.log(`✔ 导入边界检查通过（${RULES.length} 条方向规则）`);
} catch (error) {
  console.error(
    `✖ 导入边界检查失败：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
