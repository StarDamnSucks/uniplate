-- ============================================================================
-- 树结构完整性与软删除守卫预检（只读，可重复执行）
--
-- 适用迁移：
--   20261101150000_tree_integrity_constraints（父存在/环检测触发器）
--   20261101170000_tree_advisory_lock（advisory lock 串行化 + 软删除守卫）
--
-- 用法：
--   psql "$DATABASE_URL" -f packages/database/prisma/preflight/preflight-tree-integrity.sql
--
-- 说明：
--   1. 本脚本只执行 SELECT，不会修改任何数据。
--   2. 四节检查均期望 0 行；出现非 0 行时必须先人工修复数据，再执行迁移。
--      触发器只保证之后的写入合法，不会回溯修复历史脏数据。
--   3. 软删除守卫会拒绝“仍有未删除子节点”的删除操作；若第 4 节有结果，
--      上线后这些父节点将无法通过业务接口继续删除，需要先迁移或清理子节点。
-- ============================================================================


-- ============================================================================
-- 1. 自指部门/菜单（期望 0 行）
--
-- 迁移会新增 CHECK (parent_id <> id)，全表校验，软删除行同样会阻塞。
-- 父级哨兵 parent_id = 0 不受影响。
-- ============================================================================

SELECT 'dept_self' AS check_name, dept_id, dept_name
FROM sys_dept WHERE parent_id = dept_id;

SELECT 'menu_self' AS check_name, menu_id, menu_name
FROM sys_menu WHERE parent_id = menu_id;


-- ============================================================================
-- 2. 孤儿父节点（期望 0 行）
--
-- 父节点不存在或父节点已软删除，均视为孤儿。迁移后的触发器会拒绝
-- 指向此类父节点的新写入，历史数据不会自动修复。
-- ============================================================================

SELECT 'dept_orphan' AS check_name, c.dept_id, c.parent_id
FROM sys_dept c
LEFT JOIN sys_dept p ON p.dept_id = c.parent_id AND p.deleted_at IS NULL
WHERE c.parent_id <> 0 AND p.dept_id IS NULL;

SELECT 'menu_orphan' AS check_name, c.menu_id, c.parent_id
FROM sys_menu c
LEFT JOIN sys_menu p ON p.menu_id = c.parent_id AND p.deleted_at IS NULL
WHERE c.parent_id <> 0 AND p.menu_id IS NULL;


-- ============================================================================
-- 3. 环（期望 0 行）
--
-- 仅在未软删除节点间检测；CYCLE 子句在检测到重复节点时置 is_cycle。
-- 应用层与触发器都会拒绝成环，但历史脏数据仍需先修复。
-- ============================================================================

WITH RECURSIVE dept_cycle AS (
  SELECT dept_id, parent_id FROM sys_dept WHERE deleted_at IS NULL
  UNION ALL
  SELECT d.dept_id, d.parent_id
  FROM sys_dept d
  JOIN dept_cycle c ON d.dept_id = c.parent_id
  WHERE d.deleted_at IS NULL
) CYCLE dept_id SET is_cycle USING path
SELECT 'dept_cycle' AS check_name, dept_id
FROM dept_cycle WHERE is_cycle;

WITH RECURSIVE menu_cycle AS (
  SELECT menu_id, parent_id FROM sys_menu WHERE deleted_at IS NULL
  UNION ALL
  SELECT m.menu_id, m.parent_id
  FROM sys_menu m
  JOIN menu_cycle c ON m.menu_id = c.parent_id
  WHERE m.deleted_at IS NULL
) CYCLE menu_id SET is_cycle USING path
SELECT 'menu_cycle' AS check_name, menu_id
FROM menu_cycle WHERE is_cycle;


-- ============================================================================
-- 4. 软删除父节点下仍有活跃子节点（期望 0 行）
--
-- 新软删除守卫会拒绝删除仍有未删除子节点的父节点；以下历史数据在
-- 迁移后无法再通过正常删除流程清理，需先决定子节点归属（迁移/一并删除）。
-- ============================================================================

SELECT 'dept_active_child_of_deleted' AS check_name, c.dept_id
FROM sys_dept c
JOIN sys_dept p ON p.dept_id = c.parent_id
WHERE c.deleted_at IS NULL AND p.deleted_at IS NOT NULL;

SELECT 'menu_active_child_of_deleted' AS check_name, c.menu_id
FROM sys_menu c
JOIN sys_menu p ON p.menu_id = c.parent_id
WHERE c.deleted_at IS NULL AND p.deleted_at IS NOT NULL;
