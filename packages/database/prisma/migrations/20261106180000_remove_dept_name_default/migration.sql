-- dept_name 有 CHECK (char_length(btrim(dept_name)) BETWEEN 1 AND 64)，
-- 保留 DEFAULT '' 会在绕过 DTO 校验的写入路径产生约束冲突。
ALTER TABLE "sys_dept" ALTER COLUMN "dept_name" DROP DEFAULT;
