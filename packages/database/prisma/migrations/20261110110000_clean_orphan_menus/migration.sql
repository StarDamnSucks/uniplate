-- 清理 parent_id 指向已删除菜单的孤儿菜单子树
--
-- 20261105210000_drop_config_notice_modules 只删除了命中 path/permission 的
-- 菜单行；若自定义库在这些节点下挂了子菜单，子菜单会因 parent_id 悬空而
-- 从菜单树中静默消失。这里递归收集孤儿根及其全部后代，先删角色关联，
-- 再从叶子向根删除，满足树删除守卫。

DO $$
DECLARE
    max_depth INT;
    depth_cursor INT;
BEGIN
    IF to_regclass('public.sys_menu') IS NULL THEN
        RETURN;
    END IF;

    CREATE TEMP TABLE tmp_orphan_menu (
        menu_id BIGINT PRIMARY KEY,
        depth INT NOT NULL
    ) ON COMMIT DROP;

    WITH RECURSIVE orphan_tree AS (
        -- 孤儿根：父节点不存在（parent_id=0 是合法哨兵，不参与）
        SELECT m.menu_id, 0 AS depth
        FROM public.sys_menu m
        WHERE m.parent_id <> 0
          AND NOT EXISTS (
              SELECT 1 FROM public.sys_menu p WHERE p.menu_id = m.parent_id
          )
        UNION
        -- 递归收集后代；UNION 去重，避免脏数据成环时无限展开
        SELECT c.menu_id, t.depth + 1
        FROM public.sys_menu c
        INNER JOIN orphan_tree t ON c.parent_id = t.menu_id
    )
    INSERT INTO tmp_orphan_menu (menu_id, depth)
    SELECT menu_id, MAX(depth)
    FROM orphan_tree
    GROUP BY menu_id;

    IF NOT EXISTS (SELECT 1 FROM tmp_orphan_menu) THEN
        RETURN;
    END IF;

    -- 先断开角色授权，避免关联表残留
    DELETE FROM public.sys_role_menu
    WHERE menu_id IN (SELECT menu_id FROM tmp_orphan_menu);

    SELECT COALESCE(MAX(depth), 0) INTO max_depth FROM tmp_orphan_menu;

    -- 从叶子向根删除，满足 BEFORE DELETE 的「仍有子菜单」守卫
    FOR depth_cursor IN REVERSE max_depth..0 LOOP
        DELETE FROM public.sys_menu
        WHERE menu_id IN (
            SELECT menu_id FROM tmp_orphan_menu WHERE depth = depth_cursor
        );
    END LOOP;

    RAISE NOTICE '已清理 % 个孤儿菜单', (SELECT count(*) FROM tmp_orphan_menu);
END $$;
