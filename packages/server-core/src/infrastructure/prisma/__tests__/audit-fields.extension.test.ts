/**
 * @file 审计字段扩展测试
 */
import { Logger } from "@nestjs/common";
import { requestContextStore } from "../../../common/request-context";
import { auditFieldsExtension } from "../extensions/audit-fields.extension";

describe("auditFieldsExtension", () => {
  it("请求上下文缺失时应跳过填充并记录 debug 日志", async () => {
    const debug = vi
      .spyOn(Logger.prototype, "debug")
      .mockImplementation(() => {});
    const query = vi.fn().mockResolvedValue({});

    await auditFieldsExtension.query.$allModels.create({
      model: "SysUser",
      args: { data: { username: "test" } },
      query,
    });

    expect(debug).toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith({
      data: { username: "test" },
    });
  });

  it("请求上下文存在时应自动填充 creatorId", async () => {
    const query = vi.fn().mockResolvedValue({});

    await requestContextStore.run(
      { userId: "42", username: "admin" },
      async () => {
        await auditFieldsExtension.query.$allModels.create({
          model: "SysUser",
          args: { data: { username: "test" } },
          query,
        });
      },
    );

    const args = query.mock.calls[0][0] as {
      data: { creatorId: bigint; createTime: Date };
    };
    expect(args.data.creatorId).toBe(BigInt(42));
    expect(args.data.createTime).toBeInstanceOf(Date);
  });
});
