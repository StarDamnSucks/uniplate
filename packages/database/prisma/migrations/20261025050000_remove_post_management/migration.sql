-- 移除岗位管理菜单及其按钮授权
DELETE FROM "sys_role_menu"
WHERE "menu_id" IN (
  SELECT "menu_id" FROM "sys_menu"
  WHERE "permission" LIKE 'system:post:%' OR "path" = '/system/posts'
);

DELETE FROM "sys_menu"
WHERE "permission" LIKE 'system:post:%' OR "path" = '/system/posts';

-- DropForeignKey
ALTER TABLE "sys_user" DROP CONSTRAINT "sys_user_post_id_fkey";

-- DropIndex
DROP INDEX "sys_user_post_id_idx";

-- AlterTable
ALTER TABLE "sys_user" DROP COLUMN "post_id";

-- DropTable
DROP TABLE "sys_post";
