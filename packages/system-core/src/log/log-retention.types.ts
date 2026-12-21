/**
 * @file 日志保留策略类型
 *
 * 对外结果类型与内部单域结果类型放在一处，避免服务、仓储互相导入实现文件。
 */

/** 日志归档结果 */
export interface LogCleanupResult {
  /** 移出在线表的操作日志条数 */
  operationLogs: number;
  /** 移出在线表的登录日志条数 */
  loginLogs: number;
  /** 是否达到最大批次上限（可能仍有积压） */
  truncated: boolean;
  /**
   * 是否存在「主键相同但内容不同」而被跳过的行
   *
   * 这类行不会被删除（内容未归档），调用方必须把它当作「部分未完成」处理，
   * 不能只看条数就报告全部成功。
   */
  conflicted: boolean;
}

/** 归档表清理结果 */
export interface LogArchivePurgeResult {
  /** 从操作日志归档表删除的条数 */
  operationLogs: number;
  /** 从登录日志归档表删除的条数 */
  loginLogs: number;
  /** 是否达到最大批次上限（可能仍有积压） */
  truncated: boolean;
}

/** 可归档的日志域 */
export type LogDomain = "operation" | "login";

/**
 * 批量清理时可选的日志数据范围
 *
 * 缺省（undefined）表示不限制：定时归档与管理员清理使用。手动清理时由
 * SysLogService 按当前用户的数据权限折算后传入，避免受限账号删掉范围外
 * 的审计日志。
 */
export interface LogArchiveScope {
  /** 操作日志：部门集合（scope 2/3/4）或仅本人（scope 5） */
  operation?: { deptIds?: bigint[]; userId?: bigint };
  /**
   * 登录日志：仅本人按单个用户名过滤，部门范围按关联用户的当前部门过滤；
   * 空部门集合表示无可见数据，必须拒绝全部登录日志。
   */
  login?: { username?: string; deptIds?: bigint[] };
}

/** 单域归档结果 */
export interface DomainArchiveResult {
  deleted: number;
  inserted: number;
  truncated: boolean;
  /** 是否存在「主键相同但内容不同」而被跳过的行 */
  conflicted: boolean;
}

/** 单域归档表清理结果 */
export interface DomainPurgeResult {
  deleted: number;
  truncated: boolean;
}

/** 单批归档完成后的进度（数值为累计值，由仓储逐批回调） */
export interface LogArchiveBatchProgress {
  /** 已归档并移出在线表的条数（累计） */
  deleted: number;
  /** 已写入归档表的条数（累计） */
  inserted: number;
  /** 已完成的批次数（从 1 开始） */
  batch: number;
}

/** 批量清理任务的总进度（带日志域） */
export interface LogCleanupProgress extends LogArchiveBatchProgress {
  /** 当前处理的日志域 */
  domain: LogDomain;
}
