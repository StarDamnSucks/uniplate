#!/bin/bash
set -e

echo "========================================"
echo "  E2E 测试环境准备"
echo "========================================"

# 检查 Docker 是否运行
if ! docker info > /dev/null 2>&1; then
  echo "❌ Docker 未运行，请先启动 Docker Desktop"
  exit 1
fi

echo "🔄 启动 Docker 服务..."
docker compose up -d

echo "⏳ 等待 PostgreSQL 就绪..."
for i in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U user > /dev/null 2>&1; then
    echo "✅ PostgreSQL 就绪"
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "❌ PostgreSQL 启动超时"
    exit 1
  fi
  sleep 1
done

echo "⏳ 等待 Redis 就绪..."
for i in $(seq 1 15); do
  if docker compose exec -T redis redis-cli ping > /dev/null 2>&1; then
    echo "✅ Redis 就绪"
    break
  fi
  if [ "$i" -eq 15 ]; then
    echo "❌ Redis 启动超时"
    exit 1
  fi
  sleep 1
done

# E2E 使用独立数据库，避免污染开发库 uniplate。
# 统一委托 scripts/e2e-reset.mjs：它内置库名/主机守卫（拒绝非 e2e/test 库、
# 默认只允许本机）、建库、migrate deploy、seed 与测试 Redis 清理。
# 这样不再有第二套 DROP SCHEMA 逻辑，也不会把 E2E_DATABASE_URL 误指向开发库。
if [ "${E2E_SKIP_RESET:-0}" = "1" ]; then
  echo "⏭️  E2E_SKIP_RESET=1，跳过数据库重建"
  exit 0
fi

node scripts/e2e-reset.mjs

echo ""
echo "========================================"
echo "  ✅ 环境就绪，可以运行 E2E 测试"
echo "  运行: pnpm test:e2e"
echo "  （Playwright 会自动启动 API 和前端服务）"
echo "========================================"
