-- CreateTable
CREATE TABLE "sys_config" (
    "config_id" SERIAL NOT NULL,
    "configName" VARCHAR(128) NOT NULL DEFAULT '',
    "configKey" VARCHAR(128) NOT NULL DEFAULT '',
    "configOptions" VARCHAR(1024) NOT NULL DEFAULT '',
    "configValue" VARCHAR(256) NOT NULL DEFAULT '',
    "isAllowChange" BOOLEAN NOT NULL,
    "creator_id" BIGINT,
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "create_time" TIMESTAMP(3),
    "remark" VARCHAR(128),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_config_pkey" PRIMARY KEY ("config_id")
);

-- CreateTable
CREATE TABLE "sys_dept" (
    "dept_id" BIGSERIAL NOT NULL,
    "parent_id" BIGINT NOT NULL DEFAULT 0,
    "ancestors" TEXT NOT NULL,
    "deptName" VARCHAR(64) NOT NULL DEFAULT '',
    "order_num" INTEGER NOT NULL DEFAULT 0,
    "leader_id" BIGINT,
    "leaderName" VARCHAR(64),
    "phone" VARCHAR(16),
    "email" VARCHAR(128),
    "status" INTEGER NOT NULL DEFAULT 0,
    "creator_id" BIGINT,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_dept_pkey" PRIMARY KEY ("dept_id")
);

-- CreateTable
CREATE TABLE "sys_login_info" (
    "info_id" BIGSERIAL NOT NULL,
    "username" VARCHAR(50) NOT NULL DEFAULT '',
    "ip_address" VARCHAR(128) NOT NULL DEFAULT '',
    "login_location" VARCHAR(255) NOT NULL DEFAULT '',
    "browser" VARCHAR(50) NOT NULL DEFAULT '',
    "operation_system" VARCHAR(50) NOT NULL DEFAULT '',
    "status" INTEGER NOT NULL DEFAULT 0,
    "msg" VARCHAR(255) NOT NULL DEFAULT '',
    "login_time" TIMESTAMP(3),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_login_info_pkey" PRIMARY KEY ("info_id")
);

-- CreateTable
CREATE TABLE "sys_menu" (
    "menu_id" BIGSERIAL NOT NULL,
    "menuName" VARCHAR(64) NOT NULL,
    "menu_type" INTEGER NOT NULL DEFAULT 0,
    "router_name" VARCHAR(255) NOT NULL DEFAULT '',
    "parent_id" BIGINT NOT NULL DEFAULT 0,
    "path" VARCHAR(255),
    "is_button" BOOLEAN NOT NULL DEFAULT false,
    "permission" VARCHAR(128),
    "meta_info" VARCHAR(1024) NOT NULL DEFAULT '{}',
    "status" INTEGER NOT NULL DEFAULT 0,
    "remark" VARCHAR(256) DEFAULT '',
    "creator_id" BIGINT,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_menu_pkey" PRIMARY KEY ("menu_id")
);

-- CreateTable
CREATE TABLE "sys_notice" (
    "notice_id" SERIAL NOT NULL,
    "noticeTitle" VARCHAR(64) NOT NULL,
    "notice_type" INTEGER NOT NULL,
    "noticeContent" TEXT,
    "status" INTEGER NOT NULL DEFAULT 0,
    "creator_id" BIGINT NOT NULL,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "remark" VARCHAR(255) NOT NULL DEFAULT '',
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_notice_pkey" PRIMARY KEY ("notice_id")
);

-- CreateTable
CREATE TABLE "sys_operation_log" (
    "operation_id" BIGSERIAL NOT NULL,
    "business_type" INTEGER NOT NULL DEFAULT 0,
    "request_method" INTEGER NOT NULL DEFAULT 0,
    "request_module" VARCHAR(64) NOT NULL DEFAULT '',
    "request_url" VARCHAR(256) NOT NULL DEFAULT '',
    "called_method" VARCHAR(128) NOT NULL DEFAULT '',
    "operator_type" INTEGER NOT NULL DEFAULT 0,
    "user_id" BIGINT DEFAULT 0,
    "username" VARCHAR(32) DEFAULT '',
    "operator_ip" VARCHAR(128) NOT NULL DEFAULT '',
    "operator_location" VARCHAR(256) DEFAULT '',
    "dept_id" BIGINT DEFAULT 0,
    "deptName" VARCHAR(64),
    "operation_param" VARCHAR(2048) DEFAULT '',
    "operation_result" VARCHAR(2048) DEFAULT '',
    "status" INTEGER NOT NULL DEFAULT 1,
    "error_stack" VARCHAR(2048) DEFAULT '',
    "operation_time" TIMESTAMP(3) NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_operation_log_pkey" PRIMARY KEY ("operation_id")
);

-- CreateTable
CREATE TABLE "sys_post" (
    "post_id" BIGSERIAL NOT NULL,
    "postCode" VARCHAR(64) NOT NULL,
    "postName" VARCHAR(64) NOT NULL,
    "post_sort" INTEGER NOT NULL,
    "status" INTEGER NOT NULL,
    "remark" VARCHAR(512),
    "creator_id" BIGINT,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_post_pkey" PRIMARY KEY ("post_id")
);

-- CreateTable
CREATE TABLE "sys_role" (
    "role_id" BIGSERIAL NOT NULL,
    "roleName" VARCHAR(32) NOT NULL,
    "role_key" VARCHAR(128) NOT NULL,
    "role_sort" INTEGER NOT NULL,
    "data_scope" INTEGER DEFAULT 1,
    "dept_id_set" VARCHAR(1024) DEFAULT '',
    "status" INTEGER NOT NULL,
    "creator_id" BIGINT,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "remark" VARCHAR(512),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_role_pkey" PRIMARY KEY ("role_id")
);

-- CreateTable
CREATE TABLE "sys_role_menu" (
    "role_id" BIGINT NOT NULL,
    "menu_id" BIGINT NOT NULL,

    CONSTRAINT "sys_role_menu_pkey" PRIMARY KEY ("role_id","menu_id")
);

-- CreateTable
CREATE TABLE "sys_user_role" (
    "user_id" BIGINT NOT NULL,
    "role_id" BIGINT NOT NULL,

    CONSTRAINT "sys_user_role_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "sys_user" (
    "user_id" BIGSERIAL NOT NULL,
    "post_id" BIGINT,
    "role_id" BIGINT,
    "dept_id" BIGINT,
    "username" VARCHAR(64) NOT NULL,
    "nickname" VARCHAR(32) NOT NULL,
    "user_type" INTEGER NOT NULL DEFAULT 0,
    "email" VARCHAR(128) DEFAULT '',
    "phone_number" VARCHAR(18) DEFAULT '',
    "sex" INTEGER DEFAULT 0,
    "avatar" VARCHAR(512) DEFAULT '',
    "password" VARCHAR(128) NOT NULL DEFAULT '',
    "status" INTEGER NOT NULL DEFAULT 0,
    "login_ip" VARCHAR(128) DEFAULT '',
    "login_date" TIMESTAMP(3),
    "is_admin" BOOLEAN NOT NULL DEFAULT false,
    "refresh_token_hash" VARCHAR(255),
    "creator_id" BIGINT,
    "create_time" TIMESTAMP(3),
    "updater_id" BIGINT,
    "update_time" TIMESTAMP(3),
    "remark" VARCHAR(512),
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sys_user_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sys_config_configKey_key" ON "sys_config"("configKey");
