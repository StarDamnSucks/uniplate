/**
 * @file 用户管理服务（门面）
 *
 * 对外保持原有 API，内部按用例委托：
 * - 读路径 → {@link UserQueryService}
 * - 写路径 → {@link UserWriteService}
 * - 授权判定 → {@link UserAuthzService}
 *
 * 控制器与测试只依赖本门面，拆分不改变调用方契约。
 */

import { Injectable } from "@nestjs/common";
import type {
  CurrentUser,
  DtoConforms,
  Expect,
} from "@uniplate/server-core";
import type { SensitiveAccessRequestInfo } from "../log/sensitive-access-audit.service";
import type { SensitiveFieldsResponseDto } from "../log/dto/sensitive-access.dto";
import type {
  UserDetailResponseDto,
  UserListItemResponseDto,
} from "./dto/user-response.dto";
import { UserQueryService } from "./user-query.service";
import { UserWriteService } from "./user-write.service";
import { CreateUserDto } from "./dto/create-user.dto";
import { UpdateUserDto } from "./dto/update-user.dto";
import { ResetUserPasswordDto } from "./dto/reset-user-password.dto";
import { ListUserDto } from "./dto/list-user.dto";
import { BatchRemoveUserDto } from "./dto/batch-remove-user.dto";
import { BatchUpdateUserStatusDto } from "./dto/batch-update-user-status.dto";

@Injectable()
export class SysUserService {
  constructor(
    private readonly query: UserQueryService,
    private readonly write: UserWriteService,
  ) {}

  /** 查询用户列表 */
  list(query: ListUserDto, currentUser: CurrentUser) {
    return this.query.list(query, currentUser);
  }

  /** 查看用户敏感字段（带数据范围校验与服务端审计） */
  revealSensitiveFields(
    id: bigint,
    field: string | undefined,
    currentUser: CurrentUser,
    requestInfo: SensitiveAccessRequestInfo,
  ): Promise<SensitiveFieldsResponseDto> {
    return this.query.revealSensitiveFields(
      id,
      field,
      currentUser,
      requestInfo,
    );
  }

  /** 创建用户 */
  create(data: CreateUserDto, currentUser: CurrentUser) {
    return this.write.create(data, currentUser);
  }

  /** 更新用户信息 */
  update(id: bigint, data: UpdateUserDto, currentUser: CurrentUser) {
    return this.write.update(id, data, currentUser);
  }

  /** 重置用户密码 */
  resetPassword(
    id: bigint,
    data: ResetUserPasswordDto,
    currentUser: CurrentUser,
  ) {
    return this.write.resetPassword(id, data, currentUser);
  }

  /** 删除用户（逻辑删除） */
  remove(id: bigint, currentUser: CurrentUser) {
    return this.write.remove(id, currentUser);
  }

  /** 批量删除用户（逻辑删除） */
  batchRemove(dto: BatchRemoveUserDto, currentUser: CurrentUser) {
    return this.write.batchRemove(dto, currentUser);
  }

  /** 批量启用/停用用户 */
  batchUpdateStatus(
    dto: BatchUpdateUserStatusDto,
    currentUser: CurrentUser,
  ) {
    return this.write.batchUpdateStatus(dto, currentUser);
  }
}

/** 编译期断言：列表/创建/更新的实际返回类型必须与响应 DTO 一致 */
type _UserListReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysUserService["list"]>>["rows"][number],
    UserListItemResponseDto
  >
>;
type _UserCreateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysUserService["create"]>>,
    UserDetailResponseDto
  >
>;
type _UserUpdateReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysUserService["update"]>>,
    UserDetailResponseDto
  >
>;
