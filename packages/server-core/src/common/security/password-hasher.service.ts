/**
 * @file 密码哈希服务
 *
 * 对 `@uniplate/contracts/server` 的 Argon2id 实现做可注入封装：
 * - 原生异步派生，不阻塞 JS 主线程；
 * - 缓存 dummy 哈希，供「用户不存在」路径做等时校验，避免用户名枚举；
 * - 统一出口便于单测替换与后续升级成本因子。
 */

import { Injectable } from "@nestjs/common";
import {
  hashPassword,
  verifyPassword,
  type PasswordHashVerification,
} from "@uniplate/contracts/server";

/** dummy 哈希对应的占位明文（只用于耗时对齐，不参与任何认证） */
const DUMMY_PASSWORD = "dummy-for-timing-attack-prevention";

/**
 * 密码哈希服务
 *
 * Argon2id 的派生由 OpenSSL 在线程池完成，调用方仍需 `await`，
 * 但事件循环在派生期间可以继续处理其他请求。
 */
@Injectable()
export class PasswordHasherService {
  /** 懒加载的 dummy 哈希；首次失败后清空以便下次重试 */
  private dummyHash: Promise<string> | undefined;

  /**
   * 生成密码哈希
   *
   * @param password - 明文密码
   * @returns PHC 格式的 Argon2id 哈希
   */
  hash(password: string): Promise<string> {
    return hashPassword(password);
  }

  /**
   * 校验 Argon2id 哈希
   *
   * 旧 bcrypt 哈希不在这里处理，由认证安全服务做兼容分支。
   *
   * @param password - 明文密码
   * @param encodedHash - 数据库中的哈希
   * @returns 校验结果与是否需要重哈希
   */
  verify(
    password: string,
    encodedHash: string,
  ): Promise<PasswordHashVerification> {
    return verifyPassword(password, encodedHash);
  }

  /**
   * 对 dummy 哈希做一次等时校验
   *
   * 用户不存在时调用，使响应耗时与真实用户校验接近；返回值刻意丢弃。
   *
   * @param password - 明文密码
   */
  async verifyDummy(password: string): Promise<void> {
    if (!this.dummyHash) {
      this.dummyHash = hashPassword(DUMMY_PASSWORD).catch((error: unknown) => {
        this.dummyHash = undefined;
        throw error;
      });
    }
    await verifyPassword(password, await this.dummyHash);
  }
}
