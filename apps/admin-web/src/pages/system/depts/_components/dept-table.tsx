import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import {
  getCoreRowModel,
  getExpandedRowModel,
  type ExpandedState,
  useReactTable,
} from "@tanstack/react-table";

import { CrudPage } from "@/components/crud/crud-page";
import { PERMISSIONS } from "@/config/permissions";
import { DataTable } from "@/components/crud/data-table";
import { SensitiveValue } from "@/components/sensitive-value";
import { CrudFilters } from "@/components/crud/crud-toolbar";
import { DeleteConfirmDialog } from "@/components/crud/delete-confirm-dialog";
import {
  createStatusColumn,
  createTreeActionsColumn,
  createTreeFirstColumn,
} from "@/components/crud/tree-columns";
import { useCrudDialog } from "@/hooks/use-crud-dialog";
import { useDeleteHandler } from "@/hooks/use-delete-handler";
import {
  deleteDept,
  type DeleteDeptResult,
  type SysDept,
} from "@/services/dept";
import { filterTree } from "@/lib/tree";
import { revealSensitiveFields } from "@/services/sensitive";

import { DEPT_TREE_ACCESSORS } from "./dept-form-utils";
import { DeptFormDialog } from "./dept-form-dialog";

interface DeptTableProps {
  depts: SysDept[];
  loading: boolean;
  error?: string | null;
  onRefresh: () => void;
}

export function DeptTable({
  depts,
  loading,
  error,
  onRefresh,
}: DeptTableProps) {
  const dialog = useCrudDialog<SysDept>();
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [searchName, setSearchName] = useState("");
  const [createSubParent, setCreateSubParent] = useState<SysDept | null>(null);

  const filteredDepts = useMemo(() => {
    const keyword = searchName.trim().toLowerCase();
    if (!keyword) return depts;
    return filterTree(
      depts,
      (dept) => dept.deptName.toLowerCase().includes(keyword),
      DEPT_TREE_ACCESSORS,
    );
  }, [depts, searchName]);

  const hasSearch = searchName.trim().length > 0;
  useEffect(() => {
    setExpanded(hasSearch ? true : {});
  }, [hasSearch]);

  const handleEdit = useCallback(
    async (dept: SysDept) => {
      // 部门树只下发掩码值；编辑表单必须拿到完整值，否则保存会把掩码写回数据库
      try {
        const fields = await revealSensitiveFields("dept-list", dept.id);
        // 负责人姓名不在敏感字段接口里，沿用列表值
        dialog.openEdit({
          ...dept,
          phone: fields["phone"] ?? "",
          email: fields["email"] ?? "",
        });
      } catch {
        toast.error("无法获取部门完整信息，请稍后重试");
      }
    },
    [dialog],
  );
  const handleCreateSub = useCallback(
    (dept: SysDept) => {
      setCreateSubParent(dept);
      dialog.openCreate();
    },
    [dialog],
  );
  const handleDeleteClick = useCallback(
    (dept: SysDept) => dialog.openDelete(dept),
    [dialog],
  );

  const handleDelete = useDeleteHandler({
    deleteApi: deleteDept,
    selected: dialog.selected,
    setSubmitting: dialog.setSubmitting,
    close: dialog.close,
    onRefresh,
    entityName: "部门",
    // L23: 删除部门会同步移除其他角色的自定义数据权限，必须让操作者知情
    onDeleted: (result) => {
      const { affectedRoleCount, affectedRoleNames } =
        result as DeleteDeptResult;
      if (!affectedRoleCount) return;
      const names = (affectedRoleNames ?? []).slice(0, 3).join("、");
      const suffix =
        affectedRoleCount > 3 ? ` 等 ${affectedRoleCount} 个角色` : "";
      toast.warning(
        `已同时移除 ${names}${suffix} 的自定义数据权限，请复核其可见范围`,
      );
    },
  });

  const columns = useMemo(
    () => [
      createTreeFirstColumn<SysDept>({
        accessorKey: "deptName",
        header: "部门名称",
        getName: (d) => d.deptName,
        getLabel: "部门",
        getId: (d) => d.id,
      }),
      {
        id: "orderNum",
        accessorKey: "orderNum" as const,
        header: "排序",
        size: 90,
        cell: ({ row }: { row: { original: SysDept } }) => (
          <span className="text-sm">{row.original.orderNum}</span>
        ),
      },
      {
        id: "leader",
        accessorKey: "leader" as const,
        header: "负责人",
        size: 140,
        cell: ({ row }: { row: { original: SysDept } }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.leader || "-"}
          </span>
        ),
      },
      {
        id: "phone",
        accessorKey: "phone" as const,
        header: "联系电话",
        size: 150,
        cell: ({ row }: { row: { original: SysDept } }) => (
          <SensitiveValue
            value={row.original.phone}
            kind="phone"
            scene="dept-list"
            field="phone"
            targetId={String(row.original.id)}
            permission={PERMISSIONS.systemDeptList}
            className="text-sm text-muted-foreground"
          />
        ),
      },
      {
        id: "email",
        accessorKey: "email" as const,
        header: "邮箱",
        size: 200,
        cell: ({ row }: { row: { original: SysDept } }) => (
          <SensitiveValue
            value={row.original.email}
            kind="email"
            scene="dept-list"
            field="email"
            targetId={String(row.original.id)}
            permission={PERMISSIONS.systemDeptList}
            className="text-sm text-muted-foreground"
          />
        ),
      },
      createStatusColumn<SysDept>(),
      createTreeActionsColumn<SysDept>({
        getName: (d) => d.deptName,
        onEdit: (dept) => {
          void handleEdit(dept);
        },
        onCreateSub: handleCreateSub,
        onDelete: handleDeleteClick,
        editPermission: PERMISSIONS.systemDeptEdit,
        createPermission: PERMISSIONS.systemDeptAdd,
        deletePermission: PERMISSIONS.systemDeptRemove,
      }),
    ],
    [handleEdit, handleCreateSub, handleDeleteClick],
  );

  const table = useReactTable({
    data: filteredDepts,
    columns,
    state: { expanded },
    onExpandedChange: setExpanded,
    getRowId: (row) => String(row.id),
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getSubRows: (row) => row.children ?? [],
    enableExpanding: true,
    autoResetExpanded: false,
  });

  return (
    <CrudPage
      description="维护组织架构和部门层级，支持树形展开、编辑与删除。"
      loading={loading}
      createText="新建部门"
      createPermission={PERMISSIONS.systemDeptAdd}
      onCreate={() => {
        setCreateSubParent(null);
        dialog.openCreate();
      }}
      onRefresh={onRefresh}
      filters={
        <CrudFilters
          searchFields={[
            {
              key: "deptName",
              placeholder: "搜索部门名称",
              value: searchName,
              onChange: setSearchName,
            },
          ]}
          onClearFilters={() => setSearchName("")}
        />
      }
    >
      <DataTable
        table={table}
        total={depts.length}
        loading={loading}
        error={error}
        onRetry={onRefresh}
        emptyText={hasSearch ? "未找到匹配部门，试试清空筛选" : "暂无部门数据"}
        hidePagination
        virtualRows
      />

      <DeptFormDialog
        open={dialog.isCreate || dialog.isEdit}
        action={dialog.isCreate ? "create" : dialog.isEdit ? "edit" : null}
        selectedDept={dialog.isEdit ? dialog.selected : null}
        defaultParentId={createSubParent?.id}
        allDepts={depts}
        onClose={() => {
          dialog.close();
          setCreateSubParent(null);
        }}
        onSuccess={() => {
          dialog.close();
          setCreateSubParent(null);
          onRefresh();
        }}
      />

      <DeleteConfirmDialog
        open={dialog.isDelete}
        onClose={dialog.close}
        onConfirm={handleDelete}
        loading={dialog.submitting}
        entityName="部门"
        itemName={dialog.selected?.deptName}
        description="存在下级部门时无法删除，请先处理下级部门；此操作不可撤销。"
      />
    </CrudPage>
  );
}
