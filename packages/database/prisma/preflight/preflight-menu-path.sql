-- ============================================================================
-- sys_menu.path 唯一性预检（只读，可重复执行）
--
-- 适用迁移：20261108140000_menu_path_unique（部分唯一索引 sys_menu_path_active_key）
--
-- 用法：
--   psql "$DATABASE_URL" -f packages/database/prisma/preflight/preflight-menu-path.sql
--
-- 说明：
--   1. 本脚本只执行 SELECT，不会修改任何数据。
--   2. 两节检查均期望 0 行；出现非 0 行时迁移会直接失败（迁移内的 DO 块
--      同样会中止），必须先人工确认并清理重复 path 再执行 migrate deploy。
--   3. 唯一索引只约束「未删除、path 非空」的菜单：软删除行与按钮（path 为空）
--      不参与唯一性，历史删除数据不会阻塞升级。
-- ============================================================================


-- ============================================================================
-- 1. 未删除菜单中的重复 path（期望 0 行）
--
-- 同一 path 对应同一个前端路由，重复会让侧栏出现两个入口、routerName 冲突。
-- ============================================================================
SELECT path, count(*) AS duplicate_count, array_agg(menu_id ORDER BY menu_id) AS menu_ids
FROM sys_menu
WHERE deleted_at IS NULL
  AND path IS NOT NULL
  AND btrim(path) <> ''
GROUP BY path
HAVING count(*) > 1
ORDER BY duplicate_count DESC, path;


-- ============================================================================
-- 2. path 前后带空白的菜单（期望 0 行）
--
-- 索引按原值比较，' /system' 与 '/system' 会被视为不同值而绕过唯一性；
-- 建议先 trim 再建索引。
-- ============================================================================
SELECT menu_id, path
FROM sys_menu
WHERE path IS NOT NULL
  AND path <> btrim(path)
ORDER BY menu_id;


-- ============================================================================
-- 3. 危险协议的 path（期望 0 行）
--
-- 菜单 path 会进入前端路由与侧栏链接，`javascript:` / `data:` / `vbscript:`
-- 属于可执行协议，前端虽用 isSafeInternalPath 兜底拒绝，但历史脏数据应在这里清掉。
-- ============================================================================
SELECT menu_id, path
FROM sys_menu
WHERE deleted_at IS NULL
  AND path IS NOT NULL
  AND lower(btrim(path)) ~ '^(javascript|data|vbscript):'
ORDER BY menu_id;
