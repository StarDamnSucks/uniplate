/**
 * @file 业务日志装饰器
 *
 * 提供 @BizLog() 装饰器，用于标记需要记录操作日志的接口。
 * 配合 OperationLogInterceptor 使用，自动将操作记录写入 sys_operation_log 表。
 */

import { SetMetadata } from '@nestjs/common';

/** 业务日志元数据的键名 */
export const BIZ_LOG_KEY = 'bizLog';

/** 业务日志配置选项 */
export interface BizLogOptions {
  /** 业务类型（如 1=新增, 2=修改, 3=删除, 4=导出 等） */
  businessType: number;
  /** 所属模块名称（如 '用户管理'、'角色管理'） */
  module: string;
}

/**
 * 业务日志装饰器
 *
 * 标记控制器方法需要记录操作日志。使用时在路由方法上添加：
 * @BizLog({ businessType: 1, module: '用户管理' })
 *
 * @param options - 日志配置选项
 * @returns NestJS 元数据装饰器
 */
export const BizLog = (options: BizLogOptions) => SetMetadata(BIZ_LOG_KEY, options);
