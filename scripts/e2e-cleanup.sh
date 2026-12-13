#!/bin/bash
set -euo pipefail

# 清理 E2E 专用数据库中的登录日志与操作日志。
# E2E 使用 uniplate_e2e（可通过 E2E_DATABASE_URL 覆盖），不会触碰开发库。
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
E2E_DATABASE_URL="${E2E_DATABASE_URL:-postgresql://user:password@localhost:5432/uniplate_e2e?schema=public}"

# 复用共享守卫：库名、远程主机、Prisma ?host= 与 socket 都校验
DB_NAME="$(node --input-type=module -e '
  const { assertTestDatabaseUrl } = await import(process.argv[1]);
  try {
    console.log(assertTestDatabaseUrl(process.argv[2]).databaseName);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
' "$ROOT/tests/shared/e2e-target.mjs" "$E2E_DATABASE_URL")"

echo "🧹 清理 E2E 数据库日志（$DB_NAME）..."
DATABASE_URL="$E2E_DATABASE_URL" pnpm --filter=@uniplate/database exec prisma db execute \
  --schema prisma/schema.prisma \
  --stdin <<'SQL'
DELETE FROM "sys_login_info";
DELETE FROM "sys_operation_log";
SQL
echo "✅ 清理完成"
