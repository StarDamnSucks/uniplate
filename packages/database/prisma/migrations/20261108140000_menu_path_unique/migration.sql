-- sys_menu.path 唯一性：同一路径只能有一个未删除菜单
--
-- 背景：seed 的 findExistingMenuId 与前端路由都按 path 定位菜单，重复 path
-- 会让 seed 覆盖错行、侧栏出现重复入口。permission 已有部分唯一索引，
-- path 一直没有约束。
--
-- 约束范围：
--   - 只约束 deleted_at IS NULL 的行，软删除行不阻塞新建同路径菜单；
--   - 只约束 path 非空的行，按钮类型（path 为空）不受影响；
--   - 历史重复数据由预检脚本 docs/database/preflight-menu-path.sql 提前暴露，
--     迁移内再做一次断言，存在重复时直接失败而不是静默建索引失败。

DO $$
DECLARE
  duplicate_paths text;
BEGIN
  SELECT string_agg(path || ' x' || cnt, ', ' ORDER BY path)
    INTO duplicate_paths
  FROM (
    SELECT path, count(*) AS cnt
    FROM sys_menu
    WHERE deleted_at IS NULL
      AND path IS NOT NULL
      AND btrim(path) <> ''
    GROUP BY path
    HAVING count(*) > 1
  ) dup;

  IF duplicate_paths IS NOT NULL THEN
    RAISE EXCEPTION
      'sys_menu.path 存在重复值，请先清理后再迁移（预检：docs/database/preflight-menu-path.sql）：%',
      duplicate_paths;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS sys_menu_path_active_key
  ON sys_menu (path)
  WHERE deleted_at IS NULL
    AND path IS NOT NULL
    AND btrim(path) <> '';
