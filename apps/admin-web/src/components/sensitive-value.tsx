/**
 * @file 敏感信息展示组件
 *
 * 列表默认展示掩码值，只有具备对应权限的用户才能展开查看完整值。
 * 展开前先写入审计日志（失败则拒绝展开），确保每次查看 PII 都可追溯。
 */

import { useState } from "react";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { toast } from "sonner";

import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { maskValue, type MaskKind } from "@/lib/mask";
import { recordSensitiveAccess } from "@/services/log";

/** 掩码类型对应的中文名（用于无障碍标签） */
const KIND_LABELS: Record<MaskKind, string> = {
  phone: "手机号",
  email: "邮箱",
  ip: "IP 地址",
  generic: "信息",
};

export interface SensitiveValueProps {
  /** 原始值 */
  value?: string | null;
  /** 掩码类型 */
  kind?: MaskKind;
  /** 审计场景，例如 user-list */
  scene: string;
  /** 审计字段名，例如 email */
  field: string;
  /** 被查看记录主键，便于审计定位 */
  targetId?: string;
  /** 允许展开的权限码 */
  permission?: string;
  /** 值文本的额外样式 */
  className?: string;
}

/**
 * 敏感信息展示组件
 *
 * @example
 * <SensitiveValue
 *   value={user.phoneNumber}
 *   kind="phone"
 *   scene="user-list"
 *   field="phoneNumber"
 *   targetId={user.id}
 *   permission={PERMISSIONS.systemUserList}
 * />
 */
export function SensitiveValue({
  value,
  kind = "generic",
  scene,
  field,
  targetId,
  permission,
  className = "text-sm",
}: SensitiveValueProps) {
  const [revealed, setRevealed] = useState(false);
  const [pending, setPending] = useState(false);
  const masked = maskValue(value, kind);
  const label = KIND_LABELS[kind];

  // 空值不提供展开入口
  if (masked === "-") {
    return <span className={className}>-</span>;
  }

  /** 展开前先审计；审计失败时不展示明文 */
  const handleToggle = async () => {
    if (revealed) {
      setRevealed(false);
      return;
    }

    setPending(true);
    try {
      await recordSensitiveAccess({ scene, field, targetId });
      setRevealed(true);
    } catch {
      toast.error("审计记录失败，无法查看完整信息");
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className={className}>{revealed ? value : masked}</span>
      <PermissionGate permission={permission}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground hover:text-foreground"
          aria-label={`${revealed ? "隐藏" : "查看"}${label}`}
          aria-pressed={revealed}
          title={revealed ? "隐藏" : "查看完整内容（会记录审计日志）"}
          disabled={pending}
          onClick={handleToggle}
        >
          {pending ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : revealed ? (
            <EyeOff className="size-3.5" />
          ) : (
            <Eye className="size-3.5" />
          )}
        </Button>
      </PermissionGate>
    </span>
  );
}
