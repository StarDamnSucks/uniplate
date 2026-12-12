-- 树恢复守卫：父节点已软删除时禁止恢复子节点
--
-- 保留原有删除守卫行为（存在活跃子节点时拒绝软删除），并补充恢复分支。
-- 树写入串行化由 STATEMENT 级触发器（sys_dept_tree_lock_trg /
-- sys_menu_tree_lock_trg）负责，行级函数内不再获取 advisory lock。

CREATE OR REPLACE FUNCTION sys_dept_guard_soft_delete() RETURNS trigger AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM sys_dept
      WHERE parent_id = NEW.dept_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '存在子部门，不能删除' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    IF NEW.parent_id <> 0 AND NOT EXISTS (
      SELECT 1 FROM sys_dept
      WHERE dept_id = NEW.parent_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '父部门不存在，不能恢复' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sys_menu_guard_soft_delete() RETURNS trigger AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM sys_menu
      WHERE parent_id = NEW.menu_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '存在子菜单，不能删除' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    IF NEW.parent_id <> 0 AND NOT EXISTS (
      SELECT 1 FROM sys_menu
      WHERE menu_id = NEW.parent_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '父菜单不存在，不能恢复' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
