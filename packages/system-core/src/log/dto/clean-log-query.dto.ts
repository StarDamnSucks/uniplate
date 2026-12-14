import { ApiProperty } from "@nestjs/swagger";
import { IsNotEmpty, IsString } from "class-validator";

/** 日志批量清理查询参数 */
export class CleanLogQueryDto {
  /** 清理此时间之前的日志（必须带时区） */
  @ApiProperty({
    description:
      "清理此时间之前的日志，必须为带时区的完整 ISO 时间（如 2026-01-01T00:00:00+08:00），且至少保留 7 天",
    example: "2026-01-01T00:00:00+08:00",
  })
  @IsString()
  @IsNotEmpty()
  beforeDate!: string;
}
