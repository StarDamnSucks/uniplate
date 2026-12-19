/**
 * @file Swagger 响应契约断言
 *
 * 从仓库根目录的 `api-swagger.json` 读取已发布的 OpenAPI 文档，
 * 用其中的 schema 校验 controller 的真实 HTTP 响应体。
 *
 * 目的：响应 DTO 的 Swagger 装饰器（必填/可空/类型）与运行时返回值
 * 是两份独立信息，单靠 TypeScript 无法发现装饰器写错。本 helper 让
 * controller 契约测试同时校验「生成的文档」与「实际响应」。
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** OpenAPI schema 的所需子集 */
interface SwaggerSchema {
  $ref?: string;
  type?: string;
  nullable?: boolean;
  properties?: Record<string, SwaggerSchema>;
  required?: string[];
  items?: SwaggerSchema;
  allOf?: SwaggerSchema[];
  oneOf?: SwaggerSchema[];
  anyOf?: SwaggerSchema[];
  enum?: unknown[];
  additionalProperties?: boolean | SwaggerSchema;
}

/** api-swagger.json 中与校验相关的结构 */
interface SwaggerDocument {
  components?: { schemas?: Record<string, SwaggerSchema> };
}

let schemasCache: Record<string, SwaggerSchema> | undefined;

/**
 * 从当前工作目录向上查找 api-swagger.json
 *
 * 测试可能从包目录（apps/admin-api）或仓库根目录启动，向上查找最稳妥。
 */
function findSwaggerFile(start: string): string {
  let dir = start;
  for (;;) {
    const candidate = resolve(dir, "api-swagger.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        `找不到 api-swagger.json（从 ${start} 向上查找）；请先在仓库根目录生成 OpenAPI 文档`,
      );
    }
    dir = parent;
  }
}

/** 读取并缓存 OpenAPI 的 components.schemas */
function loadSchemas(): Record<string, SwaggerSchema> {
  if (schemasCache) return schemasCache;
  const file = findSwaggerFile(process.cwd());
  const document = JSON.parse(readFileSync(file, "utf8")) as SwaggerDocument;
  const schemas = document.components?.schemas;
  if (!schemas) {
    throw new Error(`${file} 缺少 components.schemas`);
  }
  schemasCache = schemas;
  return schemas;
}

/** 解析 `$ref` 指向的 schema */
function resolveRef(
  ref: string,
  schemas: Record<string, SwaggerSchema>,
): SwaggerSchema {
  const prefix = "#/components/schemas/";
  if (!ref.startsWith(prefix)) {
    throw new Error(`不支持的 $ref：${ref}`);
  }
  const name = ref.slice(prefix.length);
  const schema = schemas[name];
  if (!schema) throw new Error(`$ref 指向不存在的 schema：${name}`);
  return schema;
}

/**
 * 展开 `$ref` 与 `allOf`，得到一个可直接校验的 schema
 *
 * DTO 继承会被 Swagger 生成为 allOf（如 UserListItemResponseDto 继承
 * UserBaseResponseDto），展开后 properties/required 才能合并比较。
 */
function normalize(
  schema: SwaggerSchema,
  schemas: Record<string, SwaggerSchema>,
): SwaggerSchema {
  if (schema.$ref) {
    return normalize(resolveRef(schema.$ref, schemas), schemas);
  }
  if (!schema.allOf?.length) return schema;

  const { allOf, ...rest } = schema;
  const merged: SwaggerSchema = {
    ...rest,
    properties: { ...(schema.properties ?? {}) },
    required: [...(schema.required ?? [])],
  };
  for (const part of allOf ?? []) {
    const normalized = normalize(part, schemas);
    Object.assign(merged.properties!, normalized.properties ?? {});
    merged.required!.push(...(normalized.required ?? []));
    // 保留父 schema 的 type/nullable（子 schema 未声明时）
    if (merged.type === undefined && normalized.type !== undefined) {
      merged.type = normalized.type;
    }
    if (merged.nullable === undefined && normalized.nullable !== undefined) {
      merged.nullable = normalized.nullable;
    }
  }
  merged.required = [...new Set(merged.required)];
  return merged;
}

/** 描述值的类型，用于错误信息 */
function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * 递归校验一个值是否符合 schema
 *
 * @param schema - 已展开的 schema
 * @param value - 待校验值（必须是 JSON 序列化后的形态）
 * @param path - 当前路径，用于错误定位
 * @param schemas - 全部 schema，用于解析嵌套 $ref
 */
function validate(
  schema: SwaggerSchema,
  value: unknown,
  path: string,
  schemas: Record<string, SwaggerSchema>,
): void {
  const resolved = normalize(schema, schemas);

  if (value === null) {
    if (resolved.nullable) return;
    throw new Error(`${path}: 不允许为 null`);
  }

  if (resolved.oneOf?.length) {
    const errors: string[] = [];
    for (const option of resolved.oneOf) {
      try {
        validate(option, value, path, schemas);
        return;
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    throw new Error(`${path}: 不匹配 oneOf 任一分支\n${errors.join("\n")}`);
  }

  if (resolved.anyOf?.length) {
    const matched = resolved.anyOf.some((option) => {
      try {
        validate(option, value, path, schemas);
        return true;
      } catch {
        return false;
      }
    });
    if (!matched) throw new Error(`${path}: 不匹配 anyOf 任一分支`);
    return;
  }

  if (resolved.enum && !resolved.enum.includes(value)) {
    throw new Error(
      `${path}: ${JSON.stringify(value)} 不在枚举 ${JSON.stringify(resolved.enum)} 中`,
    );
  }

  switch (resolved.type) {
    case "object": {
      if (typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${path}: 期望 object，实际 ${describe(value)}`);
      }
      const record = value as Record<string, unknown>;
      const properties = resolved.properties ?? {};
      for (const key of resolved.required ?? []) {
        if (!(key in record)) {
          throw new Error(`${path}: 缺少必填字段 ${key}`);
        }
      }
      for (const [key, child] of Object.entries(record)) {
        const childSchema = properties[key];
        if (!childSchema) {
          if (resolved.additionalProperties === true) continue;
          if (
            typeof resolved.additionalProperties === "object" &&
            resolved.additionalProperties !== null
          ) {
            validate(
              resolved.additionalProperties,
              child,
              `${path}.${key}`,
              schemas,
            );
            continue;
          }
          throw new Error(
            `${path}: 文档未声明的字段 ${key}（实际值 ${JSON.stringify(child)}）`,
          );
        }
        validate(childSchema, child, `${path}.${key}`, schemas);
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) {
        throw new Error(`${path}: 期望 array，实际 ${describe(value)}`);
      }
      value.forEach((item, index) => {
        validate(
          resolved.items ?? {},
          item,
          `${path}[${index}]`,
          schemas,
        );
      });
      return;
    }
    case "string":
      if (typeof value !== "string") {
        throw new Error(`${path}: 期望 string，实际 ${describe(value)}`);
      }
      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new Error(`${path}: 期望 integer，实际 ${describe(value)}`);
      }
      return;
    case "number":
      if (typeof value !== "number") {
        throw new Error(`${path}: 期望 number，实际 ${describe(value)}`);
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        throw new Error(`${path}: 期望 boolean，实际 ${describe(value)}`);
      }
      return;
    default:
      // 没有 type 的 schema（如任意 JSON）不做进一步限制
      return;
  }
}

/**
 * 断言响应数据符合指定 DTO 的 Swagger schema
 *
 * @param dtoName - components.schemas 中的 DTO 名称
 * @param value - HTTP 响应中的 data 字段（已 JSON 序列化）
 *
 * @example
 * expectSwaggerShape("UserListResponseDto", res.body.data);
 */
export function expectSwaggerShape(dtoName: string, value: unknown): void {
  const schemas = loadSchemas();
  const schema = schemas[dtoName];
  if (!schema) {
    throw new Error(`api-swagger.json 中不存在 schema：${dtoName}`);
  }
  validate(schema, value, dtoName, schemas);
}
