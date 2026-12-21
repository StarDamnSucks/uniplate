/**
 * @file Swagger 响应契约校验
 *
 * 从仓库根目录的 `api-swagger.json` 读取已发布的 OpenAPI 文档，
 * 用其中的 schema 校验 HTTP 响应体。
 *
 * 目的：响应 DTO 的 Swagger 装饰器（必填/可空/类型）与运行时返回值
 * 是两份独立信息，单靠 TypeScript 无法发现装饰器写错。本 helper 让
 * controller 单测与集成测试共用同一套校验逻辑：
 * - `expectSwaggerShape()`：校验某个 DTO 的 data；
 * - `collectSwaggerSchemaViolations()`：按任意 schema 收集全部违规，
 *   供运行时响应契约中间件使用（不遇错即抛，便于一次性看到所有不一致）。
 *
 * 选型说明（#326）：没有引入 ajv/openapi-response-validator 等新依赖，
 * 而是复用仓库已有的手写校验器——它已经处理当前文档用到的 OpenAPI 关键字
 * （allOf 展开、nullable、封闭对象），避免两套 schema 解释器并存，也不动
 * pnpm-lock.yaml。当前文档未使用的 JSON Schema 关键字若后续引入，再评估换用 ajv。
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** OpenAPI schema 的所需子集（覆盖当前 api-swagger.json 用到的关键字） */
export interface SwaggerSchema {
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
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean | SwaggerSchema;
}

/** OpenAPI operation 的响应定义（仅保留本仓库文档用到的部分） */
export interface SwaggerOperation {
  responses?: Record<
    string,
    {
      content?: {
        "application/json"?: {
          schema?: SwaggerSchema;
        };
      };
    }
  >;
}

/** api-swagger.json 中与校验相关的结构 */
export interface SwaggerDocument {
  openapi?: string;
  paths: Record<string, Record<string, SwaggerOperation>>;
  components?: { schemas?: Record<string, SwaggerSchema> };
}

/** 单条 schema 违规（结构对齐 Ajv 的错误字段，便于签名与白名单） */
export interface SwaggerSchemaViolation {
  /** 违规对应的关键字：type/required/additionalProperties/enum/oneOf/... */
  keyword: string;
  /** 出错值在响应体中的 JSON Pointer，如 /data/rows/0/deptId；根为 "" */
  instancePath: string;
  /** 相关字段名（缺失的必填字段、未声明的多余字段等） */
  param?: string;
  /** 人类可读描述 */
  message: string;
}

let documentCache: SwaggerDocument | undefined;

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

/**
 * 读取并缓存已提交的 OpenAPI 文档
 *
 * @throws 文档缺失或缺少 paths/components.schemas 时 fail-fast
 */
export function loadSwaggerDocument(): SwaggerDocument {
  if (documentCache) return documentCache;
  const file = findSwaggerFile(process.cwd());
  const document = JSON.parse(readFileSync(file, "utf8")) as SwaggerDocument;
  if (!document.paths || !document.components?.schemas) {
    throw new Error(`${file} 缺少 paths 或 components.schemas`);
  }
  documentCache = document;
  return document;
}

/** 读取并缓存 OpenAPI 的 components.schemas */
function loadSchemas(): Record<string, SwaggerSchema> {
  return loadSwaggerDocument().components?.schemas ?? {};
}

/** JSON Pointer 转义（RFC 6901） */
function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** 拼接子级 JSON Pointer */
export function appendJsonPointer(base: string, token: string): string {
  return `${base}/${escapePointerToken(token)}`;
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
  for (const part of allOf) {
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
    if (merged.enum === undefined && normalized.enum !== undefined) {
      merged.enum = normalized.enum;
    }
    if (
      merged.additionalProperties === undefined &&
      normalized.additionalProperties !== undefined
    ) {
      merged.additionalProperties = normalized.additionalProperties;
    }
    if (merged.items === undefined && normalized.items !== undefined) {
      merged.items = normalized.items;
    }
    if (merged.minimum === undefined && normalized.minimum !== undefined) {
      merged.minimum = normalized.minimum;
    }
    if (merged.maximum === undefined && normalized.maximum !== undefined) {
      merged.maximum = normalized.maximum;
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

/** 收集单条违规 */
function pushViolation(
  violations: SwaggerSchemaViolation[],
  keyword: string,
  instancePath: string,
  message: string,
  param?: string,
): void {
  violations.push(
    param === undefined
      ? { keyword, instancePath, message }
      : { keyword, instancePath, message, param },
  );
}

/** 供错误信息展示的路径（根节点用 $ 表示） */
function displayPath(path: string): string {
  return path || "$";
}

/**
 * 递归校验一个值是否符合 schema，收集全部违规
 *
 * @param schema - schema（会先展开 $ref/allOf）
 * @param value - 待校验值（必须是 JSON 序列化后的形态）
 * @param path - 当前节点的 JSON Pointer
 * @param schemas - 全部 schema，用于解析嵌套 $ref
 * @param violations - 违规收集器
 */
function visitSchema(
  schema: SwaggerSchema,
  value: unknown,
  path: string,
  schemas: Record<string, SwaggerSchema>,
  violations: SwaggerSchemaViolation[],
): void {
  const resolved = normalize(schema, schemas);

  if (resolved.oneOf?.length) {
    const branchErrors = resolved.oneOf.map((option) => {
      const optionViolations: SwaggerSchemaViolation[] = [];
      visitSchema(option, value, path, schemas, optionViolations);
      return optionViolations;
    });
    if (branchErrors.some((errors) => errors.length === 0)) return;
    pushViolation(
      violations,
      "oneOf",
      path,
      `${displayPath(path)}: 不匹配 oneOf 任一分支\n${branchErrors
        .flat()
        .map((item) => item.message)
        .join("\n")}`,
    );
    return;
  }

  if (resolved.anyOf?.length) {
    const matched = resolved.anyOf.some((option) => {
      const optionViolations: SwaggerSchemaViolation[] = [];
      visitSchema(option, value, path, schemas, optionViolations);
      return optionViolations.length === 0;
    });
    if (!matched) {
      pushViolation(
        violations,
        "anyOf",
        path,
        `${displayPath(path)}: 不匹配 anyOf 任一分支`,
      );
    }
    return;
  }

  if (value === null) {
    if (resolved.nullable) return;
    if (resolved.enum && !resolved.enum.includes(null)) {
      pushViolation(
        violations,
        "enum",
        path,
        `${displayPath(path)}: null 不在枚举 ${JSON.stringify(resolved.enum)} 中`,
      );
      return;
    }
    // OpenAPI schema 未声明 type 时不限制类型（如 ApiErrorResponse.data 只描述为 null）
    if (resolved.type === undefined || resolved.type === "null") return;
    pushViolation(
      violations,
      "type",
      path,
      `${displayPath(path)}: 不允许为 null（期望 ${resolved.type}）`,
    );
    return;
  }

  if (resolved.type === "null") {
    pushViolation(
      violations,
      "type",
      path,
      `${displayPath(path)}: 期望 null，实际 ${describe(value)}`,
    );
    return;
  }

  if (resolved.enum && !resolved.enum.includes(value)) {
    pushViolation(
      violations,
      "enum",
      path,
      `${displayPath(path)}: ${JSON.stringify(value)} 不在枚举 ${JSON.stringify(resolved.enum)} 中`,
    );
    return;
  }

  if (typeof value === "number") {
    if (resolved.minimum !== undefined && value < resolved.minimum) {
      pushViolation(
        violations,
        "minimum",
        path,
        `${displayPath(path)}: ${value} 小于最小值 ${resolved.minimum}`,
      );
    }
    if (resolved.maximum !== undefined && value > resolved.maximum) {
      pushViolation(
        violations,
        "maximum",
        path,
        `${displayPath(path)}: ${value} 大于最大值 ${resolved.maximum}`,
      );
    }
  }

  switch (resolved.type) {
    case "object": {
      if (typeof value !== "object" || Array.isArray(value)) {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 object，实际 ${describe(value)}`,
        );
        return;
      }
      const record = value as Record<string, unknown>;
      const properties = resolved.properties ?? {};
      for (const key of resolved.required ?? []) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) {
          pushViolation(
            violations,
            "required",
            path,
            `${displayPath(path)}: 缺少必填字段 ${key}`,
            key,
          );
        }
      }
      for (const [key, child] of Object.entries(record)) {
        const childSchema = properties[key];
        const childPath = appendJsonPointer(path, key);
        if (!childSchema) {
          if (resolved.additionalProperties === true) continue;
          if (
            typeof resolved.additionalProperties === "object" &&
            resolved.additionalProperties !== null
          ) {
            visitSchema(
              resolved.additionalProperties,
              child,
              childPath,
              schemas,
              violations,
            );
            continue;
          }
          pushViolation(
            violations,
            "additionalProperties",
            childPath,
            `${displayPath(path)}: 文档未声明的字段 ${key}（实际值 ${JSON.stringify(child)}）`,
            key,
          );
          continue;
        }
        visitSchema(childSchema, child, childPath, schemas, violations);
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 array，实际 ${describe(value)}`,
        );
        return;
      }
      value.forEach((item, index) => {
        visitSchema(
          resolved.items ?? {},
          item,
          appendJsonPointer(path, String(index)),
          schemas,
          violations,
        );
      });
      return;
    }
    case "string":
      if (typeof value !== "string") {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 string，实际 ${describe(value)}`,
        );
      }
      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 integer，实际 ${describe(value)}`,
        );
      }
      return;
    case "number":
      if (typeof value !== "number") {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 number，实际 ${describe(value)}`,
        );
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        pushViolation(
          violations,
          "type",
          path,
          `${displayPath(path)}: 期望 boolean，实际 ${describe(value)}`,
        );
      }
      return;
    default:
      // 没有 type 的 schema（如任意 JSON）不做进一步限制
      return;
  }
}

/**
 * 收集一个值相对指定 schema 的全部违规
 *
 * @param schema - OpenAPI schema（可含 $ref/allOf）
 * @param value - 待校验值（JSON 序列化后的形态）
 * @param path - 起始 JSON Pointer，默认根节点 ""
 * @param schemas - 组件 schema 表，默认读取已提交的 api-swagger.json
 * @returns 违规列表；空数组表示通过
 */
export function collectSwaggerSchemaViolations(
  schema: SwaggerSchema,
  value: unknown,
  path = "",
  schemas: Record<string, SwaggerSchema> = loadSchemas(),
): SwaggerSchemaViolation[] {
  const violations: SwaggerSchemaViolation[] = [];
  visitSchema(schema, value, path, schemas, violations);
  return violations;
}

/**
 * 收集响应数据相对指定 DTO schema 的全部违规
 *
 * @param dtoName - components.schemas 中的 DTO 名称
 * @param value - HTTP 响应中的 data 字段（JSON 序列化后的形态）
 */
export function collectSwaggerViolations(
  dtoName: string,
  value: unknown,
): SwaggerSchemaViolation[] {
  const schemas = loadSchemas();
  const schema = schemas[dtoName];
  if (!schema) {
    throw new Error(`api-swagger.json 中不存在 schema：${dtoName}`);
  }
  return collectSwaggerSchemaViolations(schema, value, "", schemas);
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
  const violations = collectSwaggerViolations(dtoName, value);
  if (violations.length > 0) {
    throw new Error(violations.map((item) => item.message).join("\n"));
  }
}
