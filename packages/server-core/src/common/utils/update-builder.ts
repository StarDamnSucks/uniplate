/**
 * @file Prisma update 输入构建工具
 *
 * 消除各 Service update 方法中重复的 `if (data.xx !== undefined) updateData.xx = data.xx` 模式。
 * 提供两种使用方式：
 *
 * 1. `pickDefined(dto, fields)` — 直接字段拷贝（DTO 字段名 = Prisma 字段名）
 * 2. `mapDefined(dto, mappings)` — 字段名映射 + 值转换
 *
 * @example
 * ```typescript
 * // 直接字段拷贝
 * pickDefined(data, ['roleName', 'roleKey', 'status'])
 * // → { roleName: 'xxx', roleKey: 'xxx', status: 1 }
 *
 * // 字段名映射
 * mapDefined(data, {
 *   leader: 'leaderName',   // data.leader → updateData.leaderName
 *   status: 'status',
 * })
 *
 * // 带值转换
 * mapDefined(data, {
 *   password: (v) => bcrypt.hashSync(v, 12),
 * })
 * ```
 */

/**
 * 从 Partial DTO 中提取指定字段（仅非 undefined 值），用于 Prisma update 输入
 *
 * 适用于 DTO 字段名与 Prisma 模型字段名完全一致的场景。
 *
 * @param dto - 部分 DTO 对象
 * @param fields - 允许提取的字段名列表
 * @returns 仅包含非 undefined 字段的对象
 *
 * @example
 * pickDefined(data, ['roleName', 'roleKey', 'status'])
 * // data.roleName !== undefined → { roleName: data.roleName }
 */
export function pickDefined<T extends object>(
  dto: Partial<T>,
  fields: (keyof T)[],
): Partial<T> {
  const result: Partial<T> = {};
  for (const field of fields) {
    if (dto[field] !== undefined) {
      result[field] = dto[field];
    }
  }
  return result;
}

/**
 * 字段名映射更新配置
 *
 * key = DTO 字段名
 * value = Prisma 字段名（字符串）或值转换函数
 */
type FieldMap<T extends object> = {
  [K in keyof T]?: string | ((value: T[K]) => unknown);
};

/**
 * 从 Partial DTO 中提取字段（支持字段名映射和值转换），用于 Prisma update 输入
 *
 * 适用于 DTO 字段名与 Prisma 模型字段名不一致，或需要值转换的场景。
 *
 * @param dto - 部分 DTO 对象
 * @param mappings - 字段映射配置
 * @returns 仅包含非 undefined 字段的对象（key 已映射为 Prisma 字段名）
 *
 * @example
 * mapDefined(data, {
 *   leader: 'leaderName',       // DTO leader → Prisma leaderName
 *   password: (v) => hash(v),   // DTO password → 转换后赋值给 password
 * })
 */
export function mapDefined<T extends object>(
  dto: Partial<T>,
  mappings: FieldMap<T>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const dtoField of Object.keys(mappings) as (keyof T)[]) {
    const value = dto[dtoField];
    if (value !== undefined) {
      const mapping: unknown = mappings[dtoField];
      if (typeof mapping === "function") {
        const convert = mapping as (input: T[typeof dtoField]) => unknown;
        result[String(dtoField)] = convert(value);
      } else if (typeof mapping === "string") {
        result[mapping] = value;
      }
    }
  }
  return result;
}
