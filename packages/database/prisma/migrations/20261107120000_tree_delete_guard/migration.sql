-- 树表物理删除守卫
--
-- 应用层统一使用软删除；但 DBA 手工 DELETE 或脚本清理时，必须先删除子节点，
-- 否则会留下 parent_id 指向已不存在记录的孤儿子树。这里增加 BEFORE DELETE
-- 行级守卫，存在任何子节点（含已软删除）时拒绝物理删除。

CREATE OR REPLACE FUNCTION sys_dept_guard_delete() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM sys_dept WHERE parent_id = OLD.dept_id
  ) THEN
    RAISE EXCEPTION '存在子部门，不能物理删除' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sys_dept_delete_check_trg ON sys_dept;
CREATE TRIGGER sys_dept_delete_check_trg
BEFORE DELETE ON sys_dept
FOR EACH ROW EXECUTE FUNCTION sys_dept_guard_delete();

CREATE OR REPLACE FUNCTION sys_menu_guard_delete() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM sys_menu WHERE parent_id = OLD.menu_id
  ) THEN
    RAISE EXCEPTION '存在子菜单，不能物理删除' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sys_menu_delete_check_trg ON sys_menu;
CREATE TRIGGER sys_menu_delete_check_trg
BEFORE DELETE ON sys_menu
FOR EACH ROW EXECUTE FUNCTION sys_menu_guard_delete();
