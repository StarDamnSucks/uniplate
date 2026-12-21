/**
 * @file 后端响应字段转换工具
 *
 * 后端返回实体时使用 Prisma 默认的数据库字段命名（如 userId、roleId），
 * 前端接口定义使用 `id` 作为统一主键名。
 * 转换函数在 API 响应到达页面组件前完成字段映射：
 * - {userId, roleId, deptId, operationId, infoId} → id
 * - 日志模型特殊字段：calledMethod → method, operationParam → operParam 等
 * - BigInt ID 统一保持字符串，避免超过 MAX_SAFE_INTEGER 时丢精度
 */
export * from "./common";
export * from "./dept";
export * from "./feature-flag";
export * from "./log";
export * from "./menu";
export * from "./role";
export * from "./user";
