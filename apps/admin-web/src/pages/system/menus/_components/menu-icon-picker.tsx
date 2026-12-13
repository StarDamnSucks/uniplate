import { useMemo, useState } from "react";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { findIconOption, getMenuIcon, ICON_OPTIONS } from "@/lib/menu-icons";
import { cn } from "@/lib/utils";

interface MenuIconPickerProps {
  /** 触发按钮 id，用于 FormField 的 label 关联 */
  id?: string;
  value?: string;
  onChange: (value: string) => void;
}

/** 菜单图标选择器（受控 Popover + 本地搜索过滤） */
export function MenuIconPicker({ id, value, onChange }: MenuIconPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const options = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return ICON_OPTIONS;
    return ICON_OPTIONS.filter(
      (option) =>
        option.label.toLowerCase().includes(keyword) ||
        option.value.toLowerCase().includes(keyword),
    );
  }, [query]);

  const SelectedIcon = getMenuIcon(value);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setQuery("");
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-label="选择菜单图标"
          aria-expanded={open}
          aria-controls="menu-icon-options"
          className="h-8 w-full justify-between"
        >
          {value ? (
            <span className="flex items-center gap-2">
              <SelectedIcon className="size-4" />
              {findIconOption(value)?.label ?? value}
            </span>
          ) : (
            <span className="text-muted-foreground">选择图标</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent id="menu-icon-options" className="w-72 p-0" align="start">
        <div className="border-b border-border/70 px-3 pt-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-8 pl-8"
              aria-label="搜索图标"
              placeholder="搜索图标..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
        <div className="grid max-h-60 grid-cols-4 gap-1 overflow-y-auto p-2">
          {options.map((option) => {
            const IconComponent = option.icon;
            const isSelected = value === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-label={`选择图标 ${option.label}`}
                aria-pressed={isSelected}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-md px-2 py-2 text-xs transition-colors",
                  isSelected
                    ? "bg-primary text-primary-foreground"
                    : "hover:bg-muted",
                )}
                onClick={() => {
                  onChange(option.value);
                  handleOpenChange(false);
                }}
              >
                <IconComponent className="size-5" />
                <span className="w-full truncate text-center">
                  {option.label}
                </span>
              </button>
            );
          })}
          {options.length === 0 && (
            <p className="col-span-4 py-6 text-center text-muted-foreground text-sm">
              未找到图标
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
