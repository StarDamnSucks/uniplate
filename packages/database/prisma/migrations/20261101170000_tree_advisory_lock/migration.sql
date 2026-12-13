-- 树结构并发加固与软删除守卫
--
-- 1. 树变更使用事务级 advisory lock 串行化，避免并发写入造成父子/环检测竞态
-- 2. 软删除 sys_dept / sys_menu 前校验不存在未删除的子节点

CREATE OR REPLACE FUNCTION sys_dept_check_parent() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sys_dept_tree')::bigint);

  IF NEW.parent_id = 0 THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM sys_dept
    WHERE dept_id = NEW.parent_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION '父部门不存在' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH RECURSIVE ancestors AS (
      SELECT dept_id, parent_id
      FROM sys_dept
      WHERE dept_id = NEW.parent_id AND deleted_at IS NULL
      UNION ALL
      SELECT d.dept_id, d.parent_id
      FROM sys_dept d
      INNER JOIN ancestors a ON d.dept_id = a.parent_id
      WHERE d.deleted_at IS NULL
    ) CYCLE dept_id SET is_cycle USING path
    SELECT 1
    FROM ancestors
    WHERE dept_id = NEW.dept_id OR is_cycle
  ) THEN
    RAISE EXCEPTION '部门层级存在循环引用' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sys_dept_guard_soft_delete() RETURNS trigger AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('sys_dept_tree')::bigint);

    IF EXISTS (
      SELECT 1 FROM sys_dept
      WHERE parent_id = NEW.dept_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '存在子部门，不能删除' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sys_dept_soft_delete_check_trg ON sys_dept;
CREATE TRIGGER sys_dept_soft_delete_check_trg
BEFORE UPDATE OF deleted_at ON sys_dept
FOR EACH ROW EXECUTE FUNCTION sys_dept_guard_soft_delete();

CREATE OR REPLACE FUNCTION sys_menu_check_parent() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint);

  IF NEW.parent_id = 0 THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM sys_menu
    WHERE menu_id = NEW.parent_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION '父菜单不存在' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH RECURSIVE ancestors AS (
      SELECT menu_id, parent_id
      FROM sys_menu
      WHERE menu_id = NEW.parent_id AND deleted_at IS NULL
      UNION ALL
      SELECT m.menu_id, m.parent_id
      FROM sys_menu m
      INNER JOIN ancestors a ON m.menu_id = a.parent_id
      WHERE m.deleted_at IS NULL
    ) CYCLE menu_id SET is_cycle USING path
    SELECT 1
    FROM ancestors
    WHERE menu_id = NEW.menu_id OR is_cycle
  ) THEN
    RAISE EXCEPTION '菜单层级存在循环引用' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sys_menu_guard_soft_delete() RETURNS trigger AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint);

    IF EXISTS (
      SELECT 1 FROM sys_menu
      WHERE parent_id = NEW.menu_id AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION '存在子菜单，不能删除' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sys_menu_soft_delete_check_trg ON sys_menu;
CREATE TRIGGER sys_menu_soft_delete_check_trg
BEFORE UPDATE OF deleted_at ON sys_menu
FOR EACH ROW EXECUTE FUNCTION sys_menu_guard_soft_delete();
