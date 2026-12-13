import { setClientCookie } from "../cookie.client";
import {
  PREFERENCE_PERSISTENCE,
  type PreferenceKey,
} from "./preferences-config";

export type { PreferenceKey } from "./preferences-config";

/**
 * 持久化偏好设置
 */
export function persistPreference(key: PreferenceKey, value: string) {
  const mode = PREFERENCE_PERSISTENCE[key];

  switch (mode) {
    case "none":
      return;

    case "client-cookie":
      setClientCookie(key, value);
      return;

    default:
      return;
  }
}
