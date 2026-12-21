/**
 * @file 操作日志写入接口
 *
 * server-core 的拦截器只依赖这个接口，具体 Prisma 写入、死信落库与部门名
 * 缓存由 system-core 实现，避免平台层持有业务表知识。
 */

/** 与具体 Prisma 模型解耦的操作日志 payload */
export interface OperationLogPayload {
  /**
   * 投递幂等键
   *
   * 同一条日志在构建时生成一次，重试与 spool 重放都复用同一个值；
   * 写入方按它去重，避免「写库成功但客户端超时」后的重试产生重复行。
   */
  deliveryKey: string;
  businessType: number;
  requestMethod: number;
  requestModule: string;
  requestUrl: string;
  calledMethod: string;
  operatorType: number;
  userId: bigint;
  username: string;
  operatorIp: string;
  operatorLocation: string;
  deptId: bigint;
  deptName: string;
  operationParam: string;
  operationResult: string;
  status: number;
  errorStack: string;
  costTime: number;
  operationTime: Date;
}

/** 操作日志写入器 */
export interface OperationLogWriter {
  /** 持久化一条操作日志 */
  write(data: OperationLogPayload): Promise<void>;

  /**
   * 写入死信表
   *
   * 在线表写入重试耗尽后调用，保证审计记录仍可人工补录。实现方不得吞掉
   * 异常：调用方据此区分「已进入死信」与「彻底丢失」。
   *
   * @param data - 原始日志 payload
   * @param error - 最后一次写入失败的错误信息
   * @param attempts - 已尝试写入在线表的次数
   */
  writeDeadLetter(
    data: OperationLogPayload,
    error: string,
    attempts: number,
  ): Promise<void>;

  /** 读取部门名称（带缓存；失败时返回空串） */
  getDeptName(deptId: string): Promise<string>;
}

/** 操作日志写入器 DI token */
export const OPERATION_LOG_WRITER = Symbol("OPERATION_LOG_WRITER");
