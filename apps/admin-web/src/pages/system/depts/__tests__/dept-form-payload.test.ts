/**
 * @file 部门表单 schema 测试
 *
 * 回归：电话曾与后端一起强制手机号格式，历史座机/分机号会阻塞整表单保存。
 */
import { describe, expect, it } from "vitest";

import {
  buildDeptPayload,
  deptFormSchema,
} from "../_components/dept-form-payload";

const BASE = {
  deptName: "技术部",
  parentId: "1",
  orderNum: "1",
  leader: "",
  phone: "",
  email: "",
  status: "1",
};

describe("deptFormSchema", () => {
  it("历史座机号应允许保存", () => {
    const result = deptFormSchema.safeParse({
      ...BASE,
      phone: "021-88886666-1234",
    });
    expect(result.success).toBe(true);
  });

  it("电话超过 18 个字符应拒绝", () => {
    const result = deptFormSchema.safeParse({ ...BASE, phone: "1".repeat(19) });
    expect(result.success).toBe(false);
  });

  it("提交时应把空电话转换为 null", () => {
    expect(buildDeptPayload({ ...BASE, phone: "" }).phone).toBeNull();
  });
});
