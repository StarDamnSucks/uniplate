-- 运行时功能开关表（#358）：默认关闭，支持用户/角色白名单与百分比灰度。
-- 小配置表，不参与软删除；更新由应用层写入并失效 Redis 缓存。

-- CreateTable
CREATE TABLE "sys_feature_flag" (
    "flag_id" BIGSERIAL NOT NULL,
    "flag_key" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255) NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "rollout_percent" SMALLINT NOT NULL DEFAULT 0,
    "target_user_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "target_role_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "create_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "update_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sys_feature_flag_pkey" PRIMARY KEY ("flag_id"),
    CONSTRAINT "sys_feature_flag_rollout_percent_check" CHECK ("rollout_percent" >= 0 AND "rollout_percent" <= 100)
);

-- CreateIndex
CREATE UNIQUE INDEX "sys_feature_flag_flag_key_key" ON "sys_feature_flag"("flag_key");
