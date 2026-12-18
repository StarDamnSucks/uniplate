/**
 * @file 日志批量清理任务 DTO
 *
 * 批量清理接口改为后台任务：受理时立即返回任务 ID，执行进度通过状态查询接口获取。
 */

import { ApiProperty } from "@nestjs/swagger";
import type { LogDomain } from "../log-retention.types";

/** 后台清理任务状态 */
export const LOG_CLEANUP_TASK_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
] as const;

/** 后台清理任务状态类型 */
export type LogCleanupTaskStatus = (typeof LOG_CLEANUP_TASK_STATUSES)[number];

/** 批量清理任务受理响应 */
export class LogCleanupTaskAcceptedDto {
  /** 后台清理任务 ID */
  @ApiProperty({
    description: "后台清理任务 ID，可用于查询执行进度",
    example: "3f1c2b1e-6a0e-4f5e-9d0c-2a7b8c9d0e1f",
  })
  taskId!: string;
}

/** 批量清理任务状态响应 */
export class LogCleanupTaskResponseDto {
  /** 任务 ID */
  @ApiProperty({
    description: "任务 ID",
    example: "3f1c2b1e-6a0e-4f5e-9d0c-2a7b8c9d0e1f",
  })
  taskId!: string;

  /** 日志域 */
  @ApiProperty({
    description: "日志域：operation 操作日志，login 登录日志",
    enum: ["operation", "login"],
    example: "operation",
  })
  domain!: LogDomain;

  /** 任务状态 */
  @ApiProperty({
    description:
      "任务状态：queued 排队中、running 执行中、completed 已完成、failed 失败",
    enum: [...LOG_CLEANUP_TASK_STATUSES],
    example: "running",
  })
  status!: LogCleanupTaskStatus;

  /** 已归档并移出在线表的日志条数 */
  @ApiProperty({
    description: "已归档并移出在线表的日志条数（执行中为当前累计值）",
    example: 1200,
  })
  deleted!: number;

  /** 是否达到单轮最大批次上限（可能仍有积压） */
  @ApiProperty({
    description: "是否达到单轮最大批次上限（可能仍有积压）",
    example: false,
  })
  truncated!: boolean;

  /** 是否存在主键相同但内容不同而未归档的记录 */
  @ApiProperty({
    description: "是否存在主键相同但内容不同而未归档的记录",
    example: false,
  })
  conflicted!: boolean;

  /** 失败原因（仅 failed 时有值） */
  @ApiProperty({
    description: "失败原因（仅 failed 时有值）",
    type: String,
    nullable: true,
    example: null,
  })
  error!: string | null;

  /** 任务创建时间（ISO 8601） */
  @ApiProperty({
    description: "任务创建时间（ISO 8601）",
    example: "2026-12-18T10:00:00.000Z",
  })
  createdAt!: string;

  /** 开始执行时间（ISO 8601） */
  @ApiProperty({
    description: "开始执行时间（ISO 8601）",
    type: String,
    nullable: true,
    example: null,
  })
  startedAt!: string | null;

  /** 结束时间（ISO 8601） */
  @ApiProperty({
    description: "结束时间（ISO 8601）",
    type: String,
    nullable: true,
    example: null,
  })
  finishedAt!: string | null;
}

/**
 * 任务内部记录
 *
 * 在响应字段之外额外保存发起人用户 ID（用于查询鉴权）与更新时间戳
 * （用于识别异常中断的陈旧 running 任务），不直接返回给客户端。
 */
export interface LogCleanupTaskRecord extends LogCleanupTaskResponseDto {
  /** 发起人用户 ID */
  userId: string;
  /** 最后更新时间（毫秒时间戳） */
  updatedAt: number;
}
