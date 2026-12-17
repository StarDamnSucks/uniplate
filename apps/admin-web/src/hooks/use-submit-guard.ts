import { useCallback, useRef, useState } from "react";

/**
 * 表单提交保护
 *
 * 同时维护 ref 与 state：ref 用于在 React 重渲染前同步拦截重复提交，
 * state 用于驱动按钮禁用与文案。适用于所有 CRUD 表单。
 *
 * 范围仅限单标签页：它拦不住其他标签页、网络层自动重试或刷新后重发。
 * 创建类接口目前没有 Idempotency-Key，重复请求最终由数据库部分唯一索引
 * 兜底（返回 409，而不是写入重复数据）。幂等键的评估结论见 README
 * 「已知限制」。
 */
export function useSubmitGuard() {
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const beginSubmit = useCallback(() => {
    if (submittingRef.current) return false;
    submittingRef.current = true;
    setSubmitting(true);
    return true;
  }, []);

  const endSubmit = useCallback(() => {
    submittingRef.current = false;
    setSubmitting(false);
  }, []);

  return { submitting, beginSubmit, endSubmit };
}
