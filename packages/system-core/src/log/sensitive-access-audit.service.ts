/**
 * @file 敏感信息查看审计服务
 *
 * 审计记录由服务端在「实际读取并返回敏感字段」时写入，而不是由前端上报：
 * 客户端可以伪造一次上报，也可以绕过上报直接查看，只有把审计绑定在
 * 真实读取路径上，操作日志才能作为可信证据。
 *
 * 写入失败时直接抛错，调用方因此不会返回明文（fail-closed）：
 * 宁可查看失败，也不留下无法追溯的 PII 披露。
 */

import { Injectable } from "@nestjs/common";
import {
  buildOperationLogData,
  type CurrentUser,
} from "@uniplate/server-core";
import { PrismaOperationLogWriter } from "./operation-log-writer.service";

/** 审计日志的业务类型（9=其他/查询类敏感操作，与既有口径一致） */
export const SENSITIVE_ACCESS_BUSINESS_TYPE = 9;

/** 审计日志的模块名 */
export const SENSITIVE_ACCESS_MODULE = "敏感信息查看";

/** 发起查看请求的 HTTP 上下文（由 controller 从请求对象提取） */
export interface SensitiveAccessRequestInfo {
  /** HTTP 方法 */
  method: string;
  /** 原始请求 URL（查询串会在落库前统一打码） */
  url: string;
  /** 客户端 IP（已按 TRUST_PROXY 配置解析） */
  ip?: string;
}

/** 一次敏感字段读取的审计内容 */
export interface SensitiveAccessRecord {
  /** 场景标识，例如 user-list / dept-list / login-log */
  scene: string;
  /** 被查看记录主键 */
  targetId: string;
  /** 本次实际返回的字段名 */
  fields: string[];
}

@Injectable()
export class SensitiveAccessAuditService {
  constructor(
    private readonly writer: PrismaOperationLogWriter,
  ) {}

  /**
   * 写入一条敏感信息查看审计
   *
   * 只记录「谁、在什么场景、查看了哪条记录的哪些字段」，不记录明文值；
   * 响应结果固定写成 `{ success: true }`，避免 PII 进入操作日志。
   *
   * @param record - 审计内容（场景、目标主键、字段名）
   * @param currentUser - 当前登录用户
   * @param request - HTTP 请求上下文
   */
  async record(
    record: SensitiveAccessRecord,
    currentUser: CurrentUser,
    request: SensitiveAccessRequestInfo,
  ): Promise<void> {
    const deptName = currentUser.deptId
      ? await this.writer.getDeptName(currentUser.deptId)
      : "";

    const payload = buildOperationLogData({
      method: request.method,
      url: request.url,
      body: {
        scene: record.scene,
        targetId: record.targetId,
        fields: record.fields,
      },
      user: {
        id: currentUser.id,
        username: currentUser.username,
        ...(currentUser.deptId ? { deptId: currentUser.deptId } : {}),
      },
      ...(request.ip !== undefined ? { ip: request.ip } : {}),
      startTime: Date.now(),
      data: { success: true },
      businessType: SENSITIVE_ACCESS_BUSINESS_TYPE,
      module: SENSITIVE_ACCESS_MODULE,
      status: 1,
      className: SensitiveAccessAuditService.name,
      handlerName: "record",
      deptName,
    });

    await this.writer.write(payload);
  }
}
