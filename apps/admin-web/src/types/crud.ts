/**
 * @file CRUD 通用类型
 *
 * 放在 types 层，避免 hooks（逻辑复用层）反向依赖 components（UI 层）。
 */

/** 状态筛选选项 */
export interface StatusFilterOption {
  value: string;
  label: string;
}

/** 搜索字段配置 */
export interface SearchFieldConfig {
  key: string;
  placeholder: string;
  value: string;
  /**
   * 外部重置信号（如「清空筛选」）
   *
   * 输入值由组件内部持有，`value` 前后都可能是空串，仅靠值变化
   * 无法通知输入框重置；该 token 变化即强制把输入框拉回 `value`。
   */
  resetToken?: number;
  /** 输入变更回调（由父组件处理本地状态更新 + debounced 请求） */
  onChange: (value: string) => void;
}
