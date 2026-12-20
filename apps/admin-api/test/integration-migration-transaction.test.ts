/**
 * @file 集成测试迁移事务单测
 *
 * psql 逐条执行非事务迁移时，中途失败会留下已执行的 DDL；
 * 之后整段重试就会在第一处已存在的对象上报错。迁移必须包在
 * 单个事务中，失败整体回滚，连接类错误的重试才是安全的。
 */

import { describe, expect, it } from "vitest";
import { buildMigrationPsqlArgs } from "./integration/helpers/testcontainers-setup";

describe("集成测试迁移 psql 参数", () => {
  it("迁移脚本以单事务执行，失败重试不会留下半成品 DDL", () => {
    const args = buildMigrationPsqlArgs("/tmp/itest_migrations.sql");

    expect(args).toContain("--single-transaction");
    expect(args).toContain("ON_ERROR_STOP=1");
    expect(args).toContain("-f");
  });
});
