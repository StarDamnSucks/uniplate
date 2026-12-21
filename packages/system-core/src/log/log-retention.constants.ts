/**
 * @file 日志保留策略常量
 *
 * 集中定义归档/清理的默认值与保留口径，供服务、调度器与仓储共用。
 */

/** 单批归档/清理的默认条数 */
export const DEFAULT_BATCH_SIZE = 5000;

/** 单轮归档/清理的默认最大批次 */
export const DEFAULT_MAX_BATCHES = 100;

/** 未配置 LOG_RETENTION_TIMEZONE 时的定时任务时区 */
export const DEFAULT_LOG_RETENTION_TIMEZONE = "Asia/Shanghai";

/**
 * 未配置 LOG_RETENTION_DAYS 时的默认保留天数
 *
 * 默认 0（永不清理）会让在线日志表无限增长；login 日志对未认证请求也会落库，
 * 长时间运行后是纯粹的空间负担。显式设置 LOG_RETENTION_DAYS=0 仍可关闭。
 *
 * 单条删除的保留期下限（sys-log.service）同样以它为准，避免「默认归档 180 天、
 * 单删却只要 7 天」这种口径不一致。
 */
export const DEFAULT_LOG_RETENTION_DAYS = 180;

/**
 * 归档表的默认保留天数
 *
 * 归档表保存的是已移出在线表的日志（含 username、IP、UA），不是永久存储：
 * 没有上限就等于永不删除。默认 365 天，与在线表默认 180 天合计约 18 个月；
 * 显式设置 LOG_ARCHIVE_RETENTION_DAYS=0 可关闭清理。
 */
export const DEFAULT_LOG_ARCHIVE_RETENTION_DAYS = 365;

/**
 * 关闭时等待在途归档批次结束的上限（毫秒）
 *
 * 超过上限后不再等待，由入口层继续关闭流程；避免归档长期占用优雅关闭窗口。
 */
export const DEFAULT_LOG_RETENTION_SHUTDOWN_WAIT_MS = 10_000;
