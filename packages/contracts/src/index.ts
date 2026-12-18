/**
 * @file 契约包兼容入口（server-only 超集）
 *
 * 保留既有导出名以兼容后端存量 import；前端必须使用 `./client`，
 * 并由 `pnpm check:structure` 的导入边界门禁兜底。
 */
export * from "./server";
