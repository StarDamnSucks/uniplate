-- 树结构完整性约束
--
-- 1. CHECK：禁止 parent_id 指向自身（parent_id = 0 为顶级哨兵，不受影响）
-- 2. 触发器：写入/变更 parent_id 时校验父节点存在且未软删除，并拒绝形成环

ALTER TABLE "sys_dept"
  ADD CONSTRAINT "sys_dept_parent_not_self_check"
  CHECK ("parent_id" <> "dept_id") NOT VALID;
ALTER TABLE "sys_dept"
  VALIDATE CONSTRAINT "sys_dept_parent_not_self_check";

ALTER TABLE "sys_menu"
  ADD CONSTRAINT "sys_menu_parent_not_self_check"
  CHECK ("parent_id" <> "menu_id") NOT VALID;
ALTER TABLE "sys_menu"
  VALIDATE CONSTRAINT "sys_menu_parent_not_self_check";

CREATE OR REPLACE FUNCTION sys_dept_check_parent() RETURNS trigger AS $$
BEGIN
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

DROP TRIGGER IF EXISTS sys_dept_parent_check_trg ON sys_dept;
CREATE TRIGGER sys_dept_parent_check_trg
BEFORE INSERT OR UPDATE OF parent_id ON sys_dept
FOR EACH ROW EXECUTE FUNCTION sys_dept_check_parent();

CREATE OR REPLACE FUNCTION sys_menu_check_parent() RETURNS trigger AS $$
BEGIN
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

DROP TRIGGER IF EXISTS sys_menu_parent_check_trg ON sys_menu;
CREATE TRIGGER sys_menu_parent_check_trg
BEFORE INSERT OR UPDATE OF parent_id ON sys_menu
FOR EACH ROW EXECUTE FUNCTION sys_menu_check_parent();
