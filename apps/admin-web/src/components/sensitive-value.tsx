/**
 * @file 敏感信息展示组件
 *
 * 列表默认展示服务端下发的掩码值，只有具备对应权限的用户才能展开查看
 * 完整值。完整值由服务端在校验数据权限后返回并写入审计，前端只负责
 * 发起请求与展示，无法伪造审计记录。
 */

import { useEffect, useState } from "react";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { toast } from "sonner";

import { PermissionGate } from "@/components/permission-gate";
import { Button } from "@/components/ui/button";
import { maskValue, type MaskKind } from "@/lib/mask";
import {
  revealSensitiveField,
  type SensitiveScene,
} from "@/services/sensitive";

/** 掩码类型对应的中文名（用于无障碍标签） */
const KIND_LABELS: Record<MaskKind, string> = {
  phone: "手机号",
  email: "邮箱",
  ip: "IP 地址",
  generic: "信息",
};

export interface SensitiveValueProps {
  /** 服务端下发的掩码值 */
  value?: string | null | undefined;
  /** 掩码类型 */
  kind?: MaskKind;
  /** 查看场景，例如 user-list */
  scene: SensitiveScene;
  /** 字段名，例如 email */
  field: string;
  /** 被查看记录主键，服务端据此校验数据权限 */
  targetId: string;
  /** 允许展开的权限码 */
  permission?: string | undefined;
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
  const [fullValue, setFullValue] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // 行被复用或列表刷新时，已展开的明文不能跟着换到另一条记录上
  useEffect(() => {
    setRevealed(false);
    setFullValue(null);
  }, [targetId, field]);

  // 服务端已掩码；这里再掩一次是防止接口回归时前端直接展示明文
  const masked = maskValue(value, kind);
  const label = KIND_LABELS[kind];

  // 空值不提供展开入口
  if (masked === "-") {
    return <span className={className}>-</span>;
  }

  /** 展开时向服务端读取明文；失败则不展示 */
  const handleToggle = async () => {
    if (revealed) {
      setRevealed(false);
      return;
    }

    setPending(true);
    try {
      const plaintext = await revealSensitiveField(scene, targetId, field);
      setFullValue(plaintext);
      setRevealed(true);
    } catch {
      toast.error("无法获取完整信息，请稍后重试");
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className={className}>
        {revealed ? (fullValue ?? "-") : masked}
      </span>
      <PermissionGate permission={permission}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground hover:text-foreground"
          aria-label={`${revealed ? "隐藏" : "查看"}${label}`}
          aria-pressed={revealed}
          title={revealed ? "隐藏" : "查看完整内容（服务端会记录审计日志）"}
          disabled={pending}
          onClick={() => {
            void handleToggle();
          }}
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
