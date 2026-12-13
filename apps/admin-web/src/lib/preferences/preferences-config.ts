/**
 * How each preference should be saved.
 *
 * "client-cookie"  → write cookie on the browser only.
 *  * "none"           → no saving, resets on reload.
 */

import type { ThemeMode } from "./theme";

export type PreferencePersistence = "none" | "client-cookie";

/**
 * All available preference keys and their value types.
 */
export type PreferenceValueMap = {
  theme_mode: ThemeMode;
};

export type PreferenceKey = keyof PreferenceValueMap;

/**
 * Default preference values on first load.
 */
export const PREFERENCE_DEFAULTS: PreferenceValueMap = {
  theme_mode: "light",
};

/**
 * How each preference is persisted.
 */
export const PREFERENCE_PERSISTENCE: Record<
  PreferenceKey,
  PreferencePersistence
> = {
  theme_mode: "client-cookie",
};
