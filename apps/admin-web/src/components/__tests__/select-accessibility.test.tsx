import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

describe("Select 可访问名称", () => {
  it("应优先使用关联 Label 作为 combobox 名称", () => {
    render(
      <div>
        <Label htmlFor="status">状态</Label>
        <Select defaultValue="1">
          <SelectTrigger id="status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1">正常</SelectItem>
            <SelectItem value="0">停用</SelectItem>
          </SelectContent>
        </Select>
      </div>,
    );

    expect(screen.getByRole("combobox", { name: "状态" })).toBeInTheDocument();
  });
});
