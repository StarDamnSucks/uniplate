import { useCallback, useRef, useState } from "react";

/**
 * 表单提交保护
 *
 * 同时维护 ref 与 state：ref 用于在 React 重渲染前同步拦截重复提交，
 * state 用于驱动按钮禁用与文案。适用于所有 CRUD 表单。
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
