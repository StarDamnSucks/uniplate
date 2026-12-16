import { describe, expect, it } from "vitest";
import { transformUser, transformOperationLog } from "../transform/index";
import type { OperationLogSummary, UserListItemResponse } from "@/types/api";

/** 最小用户响应数据 */
const baseUser: UserListItemResponse = {
  userId: "1",
  username: "admin",
  nickname: "管理员",
  email: null,
  phoneNumber: null,
  avatar: null,
  status: 1,
  isAdmin: false,
  deptId: null,
  loginIp: null,
  loginDate: null,
  deptName: "",
  roleIds: [],
  roles: [],
  createTime: "2026-10-28T00:00:00.000Z",
  updateTime: "2026-10-28T00:00:00.000Z",
};

describe("transformUser ID", () => {
  it("用户 ID 应保持字符串", () => {
    expect(transformUser(baseUser).id).toBe("1");
  });

  it("超过 MAX_SAFE_INTEGER 的 ID 也不应丢精度", () => {
    expect(transformUser({ ...baseUser, userId: "9007199254740993" }).id).toBe(
      "9007199254740993",
    );
  });
});

const summaryLogFixture = {
  operationId: "1",
  businessType: 1,
  requestMethod: 1,
  requestModule: "用户管理",
  requestUrl: "/sys-users",
  calledMethod: "create",
  operatorType: 1,
  userId: "1",
  username: "admin",
  operatorIp: "127.0.0.1",
  operatorLocation: "内网",
  deptId: "2",
  deptName: "研发部",
  status: 1,
  costTime: 10,
  operationTime: "2026-10-31T00:00:00.000Z",
} satisfies OperationLogSummary;

describe("transformOperationLog 摘要兼容", () => {
  it("摘要日志缺少大字段时应回退为空字符串", () => {
    const result = transformOperationLog(summaryLogFixture);

    expect(result.operParam).toBe("");
    expect(result.jsonResult).toBe("");
    expect(result.errorMsg).toBeUndefined();
  });

  it("requestMethod 数字编码应转换为 HTTP 方法名", () => {
    const result = transformOperationLog(summaryLogFixture);

    expect(result.requestMethod).toBe("POST");
  });
});
