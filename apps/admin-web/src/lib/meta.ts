/**
 * @file 状态/类型元数据
 *
 * 供日志、工作台等共享，避免页面之间互相引用组件实现。
 */
import { DATA_SCOPE, LOG_STATUS } from "@uniplate/contracts/client";

/** 徽章元数据 */
export interface StatusMeta {
  label: string;
  className: string;
}

/** 操作日志状态元数据 */
export const LOG_STATUS_META: Record<number, StatusMeta> = {
  [LOG_STATUS.SUCCESS]: {
    label: "成功",
    className: "border-success/30 text-success",
  },
  [LOG_STATUS.FAILED]: {
    label: "失败",
    className: "border-destructive/30 text-destructive",
  },
};

/** 业务类型元数据 */
export const BUSINESS_TYPE_META: Record<number, StatusMeta> = {
  1: { label: "新增", className: "border-primary/30 text-primary" },
  2: {
    label: "修改",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  3: { label: "删除", className: "border-destructive/30 text-destructive" },
  4: {
    label: "授权",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  5: {
    label: "导出",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  6: {
    label: "导入",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  9: {
    label: "查看",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  10: { label: "认证", className: "border-primary/30 text-primary" },
};

/** 登录日志状态元数据（与操作日志一致） */
export const LOGIN_STATUS_META = LOG_STATUS_META;

/** 数据权限范围元数据 */
export const DATA_SCOPE_META: Record<number, StatusMeta> = {
  [DATA_SCOPE.ALL]: {
    label: "全部",
    className: "border-primary/30 text-primary",
  },
  [DATA_SCOPE.CUSTOM]: {
    label: "自定义",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  [DATA_SCOPE.DEPT]: {
    label: "本部门",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  [DATA_SCOPE.DEPT_AND_CHILD]: {
    label: "部门及以下",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
  [DATA_SCOPE.SELF]: {
    label: "仅本人",
    className: "border-muted-foreground/30 text-muted-foreground",
  },
};

/** 获取状态元数据，未知状态返回带原始值的兜底样式 */
export function getStatusMeta(
  metaMap: Record<number, StatusMeta>,
  status: number,
): StatusMeta {
  return (
    metaMap[status] ?? {
      label: `状态 ${status}`,
      className: "border-muted-foreground/30 text-muted-foreground",
    }
  );
}
