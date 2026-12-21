/**
 * @file 密码哈希适配层测试
 *
 * 覆盖 Argon2id PHC 生成、校验、成本因子升级判定与 dummy 等时校验。
 */

import { argon2, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PasswordHasherService } from "../password-hasher.service";

/** 生成指定成本参数的 Argon2id PHC 哈希（用于模拟历史哈希） */
function deriveHash(
  password: string,
  memory: number,
  passes: number,
): Promise<string> {
  const salt = randomBytes(16);
  return new Promise((resolve, reject) => {
    argon2(
      "argon2id",
      {
        message: Buffer.from(password),
        nonce: salt,
        memory,
        passes,
        parallelism: 1,
        tagLength: 32,
      },
      (error, tag) => {
        if (error) {
          reject(error);
          return;
        }
        const b64 = (value: Buffer) =>
          value.toString("base64").replace(/=+$/, "");
        resolve(
          `$argon2id$v=19$m=${memory},t=${passes},p=1$${b64(salt)}$${b64(tag)}`,
        );
      },
    );
  });
}

describe("PasswordHasherService", () => {
  const hasher = new PasswordHasherService();

  it("应生成带当前成本参数的 Argon2id PHC 哈希", async () => {
    const hash = await hasher.hash("secret");

    expect(hash).toMatch(
      /^\$argon2id\$v=19\$m=32768,t=3,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    );
  });

  it("同一密码每次应生成不同哈希（随机盐）", async () => {
    const [first, second] = await Promise.all([
      hasher.hash("secret"),
      hasher.hash("secret"),
    ]);

    expect(first).not.toBe(second);
  });

  it("正确密码校验通过且无需重哈希", async () => {
    const hash = await hasher.hash("secret");

    await expect(hasher.verify("secret", hash)).resolves.toEqual({
      valid: true,
      needsRehash: false,
    });
  });

  it("错误密码校验失败", async () => {
    const hash = await hasher.hash("secret");

    await expect(hasher.verify("wrong", hash)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it("低于当前成本因子的哈希应标记需要重哈希", async () => {
    const weak = await deriveHash("secret", 16 * 1024, 2);

    await expect(hasher.verify("secret", weak)).resolves.toEqual({
      valid: true,
      needsRehash: true,
    });
  });

  it("格式非法的哈希应返回失败而不是抛错", async () => {
    await expect(hasher.verify("secret", "not-a-hash")).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
    await expect(hasher.verify("secret", "")).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it("旧 bcrypt 哈希不在本层处理（由认证服务兼容）", async () => {
    await expect(
      hasher.verify(
        "secret",
        "$2a$10$abcdefghijklmnopqrstuvwxyz0123456789ABCDE",
      ),
    ).resolves.toEqual({ valid: false, needsRehash: false });
  });

  it("dummy 校验应可重复调用且不抛错", async () => {
    await expect(hasher.verifyDummy("any")).resolves.toBeUndefined();
    await expect(hasher.verifyDummy("other")).resolves.toBeUndefined();
  });
});
