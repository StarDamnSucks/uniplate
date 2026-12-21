import { useCallback, useRef, useState } from "react";

/**
 * 表单提交保护
 *
 * 同时维护 ref 与 state：ref 用于在 React 重渲染前同步拦截重复提交，
 * state 用于驱动按钮禁用与文案。适用于所有 CRUD 表单。
 *
 * 范围仅限当前表单的在途提交：拦得住重渲染前的同步双击，但拦不住其他标签页、
 * 网络层重试或失败后的手动重试。创建类接口另由 `useCrudFormDialog` 生成
 * `Idempotency-Key` 并在重试时复用，服务端按 key 去重与重放首次响应
 * （见 README「已知限制」）；本 hook 仍负责按钮禁用与防重复点击。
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
