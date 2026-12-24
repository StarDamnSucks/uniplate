import * as React from "react";

import { useNavigate } from "react-router-dom";

import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useMenus } from "@/hooks/use-menus";
import type { NavGroup } from "@/navigation/sidebar/sidebar-items";

type SearchItem = {
  id: string;
  group: string;
  label: string;
  url: string;
};

/** 把侧栏菜单树摊平成可搜索条目，权限过滤已在 useMenus 内完成 */
function flattenGroups(groups: readonly NavGroup[]): SearchItem[] {
  const items: SearchItem[] = [];

  for (const group of groups) {
    for (const item of group.items) {
      if ("subItems" in item && item.subItems?.length) {
        for (const sub of item.subItems) {
          if (sub.disabled || !sub.url || sub.url === "#") continue;
          items.push({
            id: `${group.id}-${item.id}-${sub.id}`,
            group: group.label || item.title,
            label: sub.title,
            url: sub.url,
          });
        }
        continue;
      }

      if (!("url" in item) || item.disabled || !item.url || item.url === "#") {
        continue;
      }

      items.push({
        id: `${group.id}-${item.id}`,
        group: group.label || "菜单",
        label: item.title,
        url: item.url,
      });
    }
  }

  return items;
}

function groupBy(items: SearchItem[]) {
  const groups = [...new Set(items.map((item) => item.group))];
  return groups.map((group) => ({
    group,
    items: items.filter((item) => item.group === group),
  }));
}

export function SearchDialog() {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const navigate = useNavigate();
  const { groups } = useMenus();
  const searchItems = React.useMemo(() => flattenGroups(groups), [groups]);
  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

  const handleOpenChange = React.useCallback((value: boolean) => {
    setOpen(value);
    if (!value) setQuery("");
  }, []);

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      // 其他对话框打开时不抢占快捷键（搜索框自身除外）
      const hasOtherDialog =
        !open &&
        document.querySelector('[role="dialog"], [role="alertdialog"]') !==
          null;

      if (
        !hasOtherDialog &&
        ((e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) ||
          (e.key === "/" && !isTyping))
      ) {
        e.preventDefault();
        handleOpenChange(!open);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [handleOpenChange, open]);

  const handleSelect = (item: SearchItem) => {
    handleOpenChange(false);
    void navigate(item.url);
  };

  const renderedGroups = groupBy(searchItems);

  return (
    <>
      <Button
        onClick={() => handleOpenChange(true)}
        variant="link"
        className="px-0! font-normal text-muted-foreground hover:no-underline"
        aria-keyshortcuts="Meta+K Control+K"
      >
        <Search data-icon="inline-start" />
        搜索
        <kbd className="inline-flex h-5 select-none items-center gap-1 rounded border border-border bg-muted px-1.5 font-medium text-xs text-foreground">
          {isMac ? "⌘" : "Ctrl"} K
        </kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={handleOpenChange}
        title="搜索"
        description="搜索页面、菜单或功能"
      >
        <Command>
          <CommandInput
            placeholder="搜索页面、菜单…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>未找到结果。</CommandEmpty>
            {renderedGroups.map(({ group, items }, index) => (
              <React.Fragment key={group}>
                {index > 0 && <CommandSeparator />}
                <CommandGroup heading={group}>
                  {items.map((item) => (
                    <CommandItem
                      key={item.id}
                      value={`${item.group} ${item.label}`}
                      onSelect={() => handleSelect(item)}
                    >
                      <span className="truncate">{item.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </React.Fragment>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
