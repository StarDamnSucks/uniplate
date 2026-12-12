-- L8: 部门名称唯一索引（部分索引，仅对未删除记录生效）
-- 同一父部门下不允许有同名的未删除部门
-- 使用 PostgreSQL 部分索引（WHERE deleted_at IS NULL）避免软删除记录冲突

CREATE UNIQUE INDEX "sys_dept_parent_name_unique" ON "sys_dept" ("parent_id", "deptName") WHERE "deleted_at" IS NULL;
