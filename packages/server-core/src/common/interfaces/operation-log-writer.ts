/**
 * @file 操作日志写入接口
 *
 * server-core 的拦截器只依赖这个接口，具体 Prisma 写入与部门名缓存
 * 由 system-core 实现，避免平台层持有业务表知识。
 */

/** 与具体 Prisma 模型解耦的操作日志 payload */
export interface OperationLogPayload {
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

  /** 读取部门名称（带缓存；失败时返回空串） */
  getDeptName(deptId: string): Promise<string>;
}

/** 操作日志写入器 DI token */
export const OPERATION_LOG_WRITER = Symbol("OPERATION_LOG_WRITER");
