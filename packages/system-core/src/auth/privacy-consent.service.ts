/**
 * @file 隐私政策同意记录服务
 *
 * 登录成功后记录用户对当前隐私政策版本的同意（用户、版本、时间、IP、UA）。
 * 同一用户同一版本只保留一条记录；政策版本升级后再次登录会追加新记录。
 * 该记录属于合规留痕，写失败不应阻断登录。
 */

import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "@uniplate/server-core";
import { PRIVACY_POLICY_VERSION } from "@uniplate/contracts";

@Injectable()
export class PrivacyConsentService {
  private readonly logger = new Logger(PrivacyConsentService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 记录一次登录同意
   *
   * 幂等：唯一约束 (user_id, policy_version) + skipDuplicates，
   * 并发登录不会重复写入，也不会因冲突抛错。
   *
   * @param userId - 用户 ID
   * @param ip - 客户端 IP（可选）
   * @param userAgent - 客户端 User-Agent（可选）
   */
  async recordLoginConsent(
    userId: bigint,
    ip?: string,
    userAgent?: string,
  ): Promise<void> {
    try {
      await this.prisma.sysPrivacyConsent.createMany({
        data: [
          {
            userId,
            policyVersion: PRIVACY_POLICY_VERSION,
            ipAddress: ip ? ip.slice(0, 128) : null,
            userAgent: userAgent ? userAgent.slice(0, 512) : null,
          },
        ],
        skipDuplicates: true,
      });
    } catch (error) {
      // 同意记录失败不影响登录会话建立，但必须留下可排查的日志
      this.logger.warn(
        `记录隐私政策同意失败（userId=${String(userId)}，version=${PRIVACY_POLICY_VERSION}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
