/**
 * @file 通用 CRUD 搜索 Hook
 *
 * 封装 5 个扁平 CRUD 页面中重复的搜索状态管理模式：
 * - 搜索字段本地状态初始化与管理
 * - 防抖搜索回调
 * - searchFields useMemo 构建
 * - clearFilters 函数
 * - statusFilter useMemo
 *
 * 消除各页面中 20+ 处重复的 useState + useMemo + 防抖计时器模式。
 *
 * @example
 * ```tsx
 * const { searchFields, statusFilter, clearFilters } = useCrudSearch({
 *   params,
 *   onParamsChange,
 *   fields: [{ key: "username", placeholder: "搜索用户名/昵称..." }],
 *   hasStatusFilter: true,
 * });
 * ```
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { SearchFieldConfig, StatusFilterOption } from "@/types/crud";

/** 搜索字段配置 */
export interface CrudSearchField<T> {
  /** 参数键名（对应 params 中的字段名） */
  key: keyof T & string;
  /** 输入框占位文案 */
  placeholder: string;
}

/** useCrudSearch 配置选项 */
export interface UseCrudSearchOptions<T> {
  /** 当前查询参数 */
  params: T;
  /** 参数更新回调 */
  onParamsChange: (updater: (old: T) => T) => void;
  /** 搜索字段列表 */
  fields: CrudSearchField<T>[];
  /** 防抖延迟（毫秒），默认 300 */
  debounceMs?: number;
  /** 是否显示状态筛选下拉 */
  hasStatusFilter?: boolean;
  /** 自定义状态筛选选项（默认：全部/正常/停用） */
  statusOptions?: StatusFilterOption[];
  /** 清空筛选时需要一并重置的额外参数键（如公告类型、业务类型） */
  clearKeys?: string[];
}

/**
 * 通用 CRUD 搜索 Hook
 *
 * 管理搜索字段的本地状态（即时响应用户输入）和远程状态（防抖后同步到 params）。
 * 提供 searchFields（适配 CrudFilters）、statusFilter、clearFilters。
 */
export function useCrudSearch<T extends object>({
  params,
  onParamsChange,
  fields,
  debounceMs = 300,
  hasStatusFilter = false,
  statusOptions,
  clearKeys = [],
}: UseCrudSearchOptions<T>) {
  // 字段配置通常以字面量传入，每轮渲染引用都会变化；
  // 用 ref 读取可避免 searchFields / clearFilters 被无谓重建。
  //
  // L33：这里刻意在 render 期写入（latest ref）。不能改到 effect 里——
  // searchFields 与 hasFilters 在 render 期就读取该 ref，移入 effect 会让
  // 字段配置变化后的那一帧读到旧值。
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const statusOptionsRef = useRef(statusOptions);
  statusOptionsRef.current = statusOptions;
  const clearKeysRef = useRef(clearKeys);
  clearKeysRef.current = clearKeys;

  // 搜索值只在「清空筛选」或外部参数回填时更新（不随每次按键变化），
  // 输入框自身的即时值由 CrudFilters 内部持有，避免整表重渲染。
  const [searchValues, setSearchValues] = useState<Record<string, string>>(
    () => {
      const initial: Record<string, string> = {};
      for (const field of fields) {
        initial[field.key] = (params[field.key] as string) ?? "";
      }
      return initial;
    },
  );
  /** 外部重置信号：清空筛选时自增，通知输入框把本地值拉回受控值 */
  const [resetToken, setResetToken] = useState(0);

  // 每个搜索字段独立防抖，避免多个字段共用计时器时互相取消。
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const cancelTimer = useCallback((key: string) => {
    const timer = timersRef.current[key];
    if (timer) {
      clearTimeout(timer);
      delete timersRef.current[key];
    }
  }, []);

  const cancelAllTimers = useCallback(() => {
    for (const key of Object.keys(timersRef.current)) {
      clearTimeout(timersRef.current[key]);
    }
    timersRef.current = {};
  }, []);

  useEffect(() => cancelAllTimers, [cancelAllTimers]);

  const scheduleSearch = useCallback(
    (key: string, value: string) => {
      cancelTimer(key);
      timersRef.current[key] = setTimeout(() => {
        delete timersRef.current[key];
        onParamsChange((old) => ({
          ...old,
          pageNum: 1 as T[keyof T] & number,
          [key]: (value || undefined) as T[keyof T],
        }));
      }, debounceMs);
    },
    [cancelTimer, debounceMs, onParamsChange],
  );

  // 构建 searchFields（适配 CrudFilters 的 SearchFieldConfig 类型）。
  // 依赖里不含输入值：按键只更新 CrudFilters 内部状态，
  // 页面层的 searchFields 保持稳定，不会带着整张表一起重渲染。
  const searchFields: SearchFieldConfig[] = useMemo(
    () =>
      fieldsRef.current.map((field) => ({
        key: field.key,
        placeholder: field.placeholder,
        // 仅用于「清空筛选」/外部参数回填时把输入框拉回受控值
        value: searchValues[field.key] ?? "",
        resetToken,
        onChange: (v: string) => scheduleSearch(field.key, v),
      })),
    [scheduleSearch, searchValues, resetToken],
  );

  // 状态筛选器（适配 CrudFilters 的 statusFilter 类型）
  // 注意：仅依赖 status 字段值，不依赖整个 params 对象。
  // 否则分页参数（pageNum/pageSize）变化会导致 statusFilter 重建，
  // 进而可能触发 Select 组件的 onValueChange("All")，错误地将 pageNum 重置为 1。
  const statusValue = (params as T & { status?: number }).status;
  const statusFilter = useMemo(() => {
    if (!hasStatusFilter) return undefined;

    return {
      value: statusValue === undefined ? "All" : `${statusValue}`,
      options: statusOptionsRef.current,
      onValueChange: (value: string) => {
        onParamsChange((old) => {
          return {
            ...old,
            pageNum: 1 as T[keyof T] & number,
            status: (value === "All" ? undefined : Number(value)) as T[keyof T],
          };
        });
      },
    };
  }, [hasStatusFilter, statusValue, onParamsChange]);

  // 当前是否存在搜索或筛选条件
  const hasFilters =
    fieldsRef.current.some((field) =>
      Boolean((params as Record<string, unknown>)[field.key]),
    ) ||
    (hasStatusFilter && statusValue !== undefined) ||
    clearKeysRef.current.some(
      (key) => (params as Record<string, unknown>)[key] !== undefined,
    );

  // 清空所有搜索条件和筛选
  const clearFilters = useCallback(() => {
    // 取消所有待执行的防抖搜索，避免清空后旧值被重新写回
    cancelAllTimers();

    const resetValues: Record<string, string> = {};
    for (const field of fieldsRef.current) {
      resetValues[field.key] = "";
    }
    // 更新受控值并推进 resetToken：CrudFilters 会把输入框同步为空
    setSearchValues(resetValues);
    setResetToken((token) => token + 1);

    // 一次性重置所有字段和状态，避免共享防抖器只保留最后一次调用
    onParamsChange((old) => {
      const next = { ...old, pageNum: 1 } as T & {
        status?: number | undefined;
      };
      for (const field of fieldsRef.current) {
        (next as Record<string, unknown>)[field.key] = undefined;
      }
      for (const key of clearKeysRef.current) {
        (next as Record<string, unknown>)[key] = undefined;
      }
      if (hasStatusFilter) {
        next.status = undefined;
      }
      return next;
    });
  }, [cancelAllTimers, hasStatusFilter, onParamsChange]);

  return { searchFields, statusFilter, clearFilters, hasFilters };
}
