/**
 * @file 只读 SQL 断言
 *
 * 原生对象契约清单是数据文件，但每条 sql 会被 $queryRawUnsafe 执行。
 * 只判断「以 SELECT/WITH 开头、无分号」挡不住 `WITH ... DELETE`、
 * `SELECT setval(...)`、`SELECT ... INTO` 这类写操作，因此先去掉字符串
 * 字面量与注释，再扫描写关键字。
 */

/** 去掉注释与字符串字面量，保留语句结构 */
export function stripSqlLiterals(sql) {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
}

/** 数据修改/DDL/序列/会话相关的关键字 */
const WRITE_KEYWORD =
  /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|COPY|DO|CALL|VACUUM|ANALYZE|REFRESH|SETVAL|NEXTVAL|SET_CONFIG|PG_TERMINATE_BACKEND|PG_CANCEL_BACKEND|PG_RELOAD_CONF|INTO)\b/i;

/**
 * 断言 SQL 是单条只读查询。
 *
 * @param {string} sql - 待检查 SQL
 * @param {string} [name] - 检查项名称（错误信息用）
 * @throws {Error} 非单条只读查询时抛出
 */
export function assertReadOnlySql(sql, name = "check") {
  if (!/^\s*(SELECT|WITH)\b/i.test(sql) || sql.includes(";")) {
    throw new Error(`原生对象检查必须是单条只读 SQL：${name}`);
  }
  const stripped = stripSqlLiterals(sql);
  const match = stripped.match(WRITE_KEYWORD);
  if (match) {
    throw new Error(
      `原生对象检查包含写操作（${match[1].toUpperCase()}）：${name}`,
    );
  }
}
