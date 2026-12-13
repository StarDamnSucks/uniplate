-- 树写锁等待上限：避免 advisory lock 无限等待拖死连接池
--
-- STATEMENT 级触发器在事务内取 pg_advisory_xact_lock；并发树写入时
-- 后到的事务会一直等待。设置事务级 lock_timeout=5s，让等待超时以
-- 55P03 失败（服务层映射为 409），而不是无限占用连接。

CREATE OR REPLACE FUNCTION sys_dept_lock_tree() RETURNS trigger AS $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtext('sys_dept_tree')::bigint);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sys_menu_lock_tree() RETURNS trigger AS $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
