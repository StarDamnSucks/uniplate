import type { FeatureFlagResponse } from "@/types/api";
import type { TransformedFeatureFlag } from "@/types/models";

import { reqString } from "./common";

/** 后端返回的功能开关字段 → TransformedFeatureFlag */
export function transformFeatureFlag(
  raw: FeatureFlagResponse,
): TransformedFeatureFlag {
  return {
    id: raw.flagId != null ? String(raw.flagId) : "",
    flagKey: reqString(raw.flagKey),
    description: reqString(raw.description),
    enabled: Boolean(raw.enabled),
    rolloutPercent: raw.rolloutPercent != null ? Number(raw.rolloutPercent) : 0,
    targetUserIds: Array.isArray(raw.targetUserIds)
      ? raw.targetUserIds.map((id) => String(id))
      : [],
    targetRoleIds: Array.isArray(raw.targetRoleIds)
      ? raw.targetRoleIds.map((id) => String(id))
      : [],
    createTime: reqString(raw.createTime),
    updateTime: reqString(raw.updateTime),
  };
}
