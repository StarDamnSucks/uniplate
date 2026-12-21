/**
 * @file 服务端密码哈希契约
 *
 * 使用 Node 内置 `crypto.argon2`（OpenSSL 原生实现，异步任务在 libuv
 * 线程池执行），把 CPU 密集的密码派生移出 JS 主线程。本文件只从
 * `@uniplate/contracts/server` 导出，前端入口不得引用，避免把
 * `node:crypto` 带进浏览器依赖图。
 *
 * 存储格式采用 PHC 字符串：
 * `$argon2id$v=19$m=32768,t=3,p=1$<salt>$<tag>`
 *
 * 参数随哈希一起保存，因此升级成本因子后旧哈希仍可校验，并可按需重哈希。
 */
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

/** 密码哈希算法标识（PHC 前缀） */
export const ARGON2_ALGORITHM = "argon2id" as const;

/** Argon2 版本号（0x13） */
export const ARGON2_VERSION = 19;

/** 内存成本（KiB）；并发哈希的峰值内存约为线程数 × 该值 */
export const ARGON2_MEMORY_KIB = 32 * 1024;

/** 迭代次数 */
export const ARGON2_PASSES = 3;

/** 并行度；服务端保持 1，避免单个哈希占满整个线程池 */
export const ARGON2_PARALLELISM = 1;

/** 输出摘要长度（字节） */
export const ARGON2_TAG_LENGTH = 32;

/** 盐长度（字节） */
export const ARGON2_SALT_LENGTH = 16;

/** 解析已有哈希时允许的最大内存，防止异常数据拖垮进程 */
const MAX_VERIFY_MEMORY_KIB = 1024 * 1024;
/** 解析已有哈希时允许的最大迭代次数 */
const MAX_VERIFY_PASSES = 10;
/** 解析已有哈希时允许的最大并行度 */
const MAX_VERIFY_PARALLELISM = 16;

/** PHC 格式：$argon2id$v=19$m=...,t=...,p=...$salt$tag */
const PHC_PATTERN =
  /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** 密码校验结果 */
export interface PasswordHashVerification {
  /** 明文与哈希是否匹配 */
  valid: boolean;
  /** 哈希参数低于当前成本因子，建议在登录成功后重哈希 */
  needsRehash: boolean;
}

/** 解析后的 Argon2 PHC 哈希 */
interface ParsedArgon2Hash {
  version: number;
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  tag: Buffer;
}

/** 去掉 base64 末尾的填充，生成 PHC 使用的无填充编码 */
function toPhcBase64(value: Buffer): string {
  return value.toString("base64").replace(/=+$/, "");
}

/**
 * 调用原生 Argon2 派生密钥
 *
 * @param password - 明文密码
 * @param salt - 盐
 * @param options - 成本参数
 * @returns 派生出的摘要
 */
function deriveKey(
  password: string,
  salt: Buffer,
  options: {
    memory: number;
    passes: number;
    parallelism: number;
    tagLength: number;
  },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      ARGON2_ALGORITHM,
      {
        message: Buffer.from(password, "utf8"),
        nonce: salt,
        memory: options.memory,
        passes: options.passes,
        parallelism: options.parallelism,
        tagLength: options.tagLength,
      },
      (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      },
    );
  });
}

/**
 * 判断字符串是否为 Argon2id PHC 哈希
 *
 * @param hash - 数据库中的密码哈希
 */
export function isArgon2PasswordHash(hash: string): boolean {
  return hash.startsWith("$argon2id$");
}

/**
 * 解析 Argon2id PHC 哈希
 *
 * 参数超出合理范围时按非法哈希处理，避免被异常数据触发超大内存分配。
 *
 * @param hash - PHC 字符串
 * @returns 解析结果；格式非法返回 null
 */
function parseArgon2Hash(hash: string): ParsedArgon2Hash | null {
  const match = PHC_PATTERN.exec(hash);
  if (!match) return null;

  const version = Number(match[1]);
  const memory = Number(match[2]);
  const passes = Number(match[3]);
  const parallelism = Number(match[4]);
  const salt = Buffer.from(match[5] ?? "", "base64");
  const tag = Buffer.from(match[6] ?? "", "base64");

  if (
    !Number.isInteger(version) ||
    !Number.isInteger(memory) ||
    !Number.isInteger(passes) ||
    !Number.isInteger(parallelism) ||
    memory < 8 * parallelism ||
    memory > MAX_VERIFY_MEMORY_KIB ||
    passes < 1 ||
    passes > MAX_VERIFY_PASSES ||
    parallelism < 1 ||
    parallelism > MAX_VERIFY_PARALLELISM ||
    salt.length < 8 ||
    salt.length > 64 ||
    tag.length < 4 ||
    tag.length > 128
  ) {
    return null;
  }

  return { version, memory, passes, parallelism, salt, tag };
}

/**
 * 判断已有哈希是否需要按当前成本因子重算
 *
 * 只比较「是否弱于当前配置」：更高的参数（例如运维手动提高过成本）保持原样。
 *
 * @param parsed - 解析后的哈希参数
 */
function needsRehash(parsed: ParsedArgon2Hash): boolean {
  return (
    parsed.version < ARGON2_VERSION ||
    parsed.memory < ARGON2_MEMORY_KIB ||
    parsed.passes < ARGON2_PASSES ||
    parsed.parallelism < ARGON2_PARALLELISM ||
    parsed.tag.length < ARGON2_TAG_LENGTH
  );
}

/**
 * 生成 Argon2id 密码哈希
 *
 * @param password - 明文密码
 * @returns PHC 格式的哈希字符串
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(ARGON2_SALT_LENGTH);
  const tag = await deriveKey(password, salt, {
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_LENGTH,
  });

  return (
    `$argon2id$v=${ARGON2_VERSION}` +
    `$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}` +
    `$${toPhcBase64(salt)}$${toPhcBase64(tag)}`
  );
}

/**
 * 校验 Argon2id 密码哈希
 *
 * 非 Argon2 或格式非法的哈希返回 `valid: false`，由调用方决定是否走旧格式
 * 兼容分支；内部密码学错误正常抛出。
 *
 * @param password - 明文密码
 * @param encodedHash - 数据库中的 PHC 哈希
 * @returns 校验结果与是否需要重哈希
 */
export async function verifyPassword(
  password: string,
  encodedHash: string,
): Promise<PasswordHashVerification> {
  const parsed = parseArgon2Hash(encodedHash);
  if (!parsed) return { valid: false, needsRehash: false };

  const tag = await deriveKey(password, parsed.salt, {
    memory: parsed.memory,
    passes: parsed.passes,
    parallelism: parsed.parallelism,
    tagLength: parsed.tag.length,
  });

  const valid =
    tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);

  return {
    valid,
    needsRehash: valid && needsRehash(parsed),
  };
}
