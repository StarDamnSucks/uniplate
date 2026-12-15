-- 隐私政策同意记录：用户、政策版本、同意时间、IP 与 UA。
-- 同一用户同一政策版本只保留一条（唯一索引），政策版本升级后再次登录会新增记录。
-- 该表属于日志类数据，不参与软删除；用户被物理删除时级联清理。

-- CreateTable
CREATE TABLE "sys_privacy_consent" (
    "consent_id" BIGSERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "policy_version" VARCHAR(32) NOT NULL,
    "consented_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_address" VARCHAR(128),
    "user_agent" VARCHAR(512),

    CONSTRAINT "sys_privacy_consent_pkey" PRIMARY KEY ("consent_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sys_privacy_consent_user_id_policy_version_key" ON "sys_privacy_consent"("user_id", "policy_version");

-- CreateIndex
CREATE INDEX "sys_privacy_consent_policy_version_idx" ON "sys_privacy_consent"("policy_version");

-- CreateIndex
CREATE INDEX "sys_privacy_consent_consented_at_idx" ON "sys_privacy_consent"("consented_at");

-- AddForeignKey
ALTER TABLE "sys_privacy_consent" ADD CONSTRAINT "sys_privacy_consent_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "sys_user"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 表与字段用途说明（供数据库运维与隐私政策对账）
COMMENT ON TABLE "sys_privacy_consent" IS '隐私政策同意记录（用户、政策版本、时间、IP、UA），日志类数据不软删除';
COMMENT ON COLUMN "sys_privacy_consent"."policy_version" IS '同意时的隐私政策版本（@uniplate/contracts PRIVACY_POLICY_VERSION）';
COMMENT ON COLUMN "sys_privacy_consent"."ip_address" IS '同意时的客户端 IP，用于满足合规留痕';
COMMENT ON COLUMN "sys_privacy_consent"."user_agent" IS '同意时的 User-Agent，用于区分设备/客户端';
