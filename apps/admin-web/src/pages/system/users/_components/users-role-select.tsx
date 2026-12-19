/**
 * @file 用户角色多选控件
 *
 * 已停用角色不会出现在角色选项中，用用户详情里的角色名兜底展示并允许取消。
 */
import { useState } from "react";
import { Check, X } from "lucide-react";

import { FormField } from "@/components/forms/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SysRole } from "@/services/role";

interface UserRoleSelectProps {
  roleOptions: SysRole[];
  selectedRoleIds: string[];
  /** 已选角色 ID → 角色名（含已停用角色） */
  roleNames: Map<string, string>;
  disabled: boolean;
  /** 角色选项加载中 */
  loading?: boolean;
  /** 服务端返回的角色相关错误 */
  error?: string | undefined;
  onToggle: (roleId: string) => void;
}

/** 用户表单中的角色多选控件 */
export function UserRoleSelect({
  roleOptions,
  selectedRoleIds,
  roleNames,
  disabled,
  loading = false,
  error,
  onToggle,
}: UserRoleSelectProps) {
  const [open, setOpen] = useState(false);

  return (
    <FormField
      id="user-roles"
      label="角色"
      error={error}
      description={disabled ? "不能修改自己的状态和角色。" : undefined}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id="user-roles"
            type="button"
            variant="outline"
            role="combobox"
            aria-label="选择角色"
            aria-expanded={open}
            aria-controls="user-role-options"
            className="h-8 w-full justify-between text-foreground"
            aria-busy={loading}
            disabled={disabled || loading}
          >
            {loading
              ? "加载中…"
              : selectedRoleIds.length > 0
                ? `${selectedRoleIds.length} 个角色`
                : "请选择角色"}
          </Button>
        </PopoverTrigger>
        <PopoverContent id="user-role-options" className="w-72 p-0">
          <Command>
            <CommandInput placeholder="搜索角色..." />
            <CommandList>
              <CommandEmpty>
                {loading ? "角色加载中…" : "无匹配角色"}
              </CommandEmpty>
              <CommandGroup>
                {roleOptions.map((role) => {
                  const selected = selectedRoleIds.includes(String(role.id));
                  return (
                    <CommandItem
                      key={role.id}
                      value={`${role.roleName} ${role.roleKey ?? ""}`}
                      onSelect={() => onToggle(String(role.id))}
                    >
                      <div
                        className={cn(
                          "mr-2 flex h-4 w-4 items-center justify-center rounded-sm border border-primary",
                          selected
                            ? "bg-primary text-primary-foreground"
                            : "opacity-50 [&_svg]:invisible",
                        )}
                      >
                        <Check className="size-3" />
                      </div>
                      <span>{role.roleName}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {selectedRoleIds.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {selectedRoleIds.map((id) => {
            const role = roleOptions.find((r) => String(r.id) === id);
            const roleName = role?.roleName ?? roleNames.get(id);
            if (!roleName) return null;
            return (
              <Badge key={id} variant="secondary" className="gap-1 pr-1">
                {roleName}
                {!role && (
                  <span className="text-muted-foreground">（已停用）</span>
                )}
                <button
                  type="button"
                  aria-label={`移除角色 ${roleName}`}
                  className="ml-1 rounded-full outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onToggle(id)}
                  disabled={disabled}
                >
                  <X className="size-3" />
                </button>
              </Badge>
            );
          })}
        </div>
      )}
    </FormField>
  );
}
