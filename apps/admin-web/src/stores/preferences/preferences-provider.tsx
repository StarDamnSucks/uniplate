import { createContext, useContext, useEffect, useRef, useState } from "react";

import { type StoreApi, useStore } from "zustand";

import { THEME_MODE_VALUES } from "@/lib/preferences/theme";
import {
  applyThemeMode,
  subscribeToSystemTheme,
} from "@/lib/preferences/theme-utils";
import {
  persistPreference,
  type PreferenceKey,
} from "@/lib/preferences/preferences-storage";

import {
  createPreferencesStore,
  type PreferencesState,
} from "./preferences-store";

const PreferencesStoreContext =
  createContext<StoreApi<PreferencesState> | null>(null);

function getSafeValue<T extends string>(
  raw: string | null,
  allowed: readonly T[],
): T | undefined {
  if (!raw) return undefined;
  return allowed.includes(raw as T) ? (raw as T) : undefined;
}

function readDomState(): Partial<PreferencesState> {
  const root = document.documentElement;
  const themeMode = getSafeValue(
    root.getAttribute("data-theme-mode"),
    THEME_MODE_VALUES,
  );

  return {
    ...(themeMode ? { themeMode } : {}),
    resolvedThemeMode: root.classList.contains("dark") ? "dark" : "light",
  };
}

/** 需持久化的 store key → preferences-config key 映射 */
const PERSISTABLE_KEYS_MAP: Record<string, PreferenceKey> = {
  themeMode: "theme_mode",
};

const PERSISTABLE_KEYS = Object.keys(PERSISTABLE_KEYS_MAP) as Array<
  keyof PreferencesState
>;

export const PreferencesStoreProvider = ({
  children,
  themeMode,
}: {
  children: React.ReactNode;
  themeMode: PreferencesState["themeMode"];
}) => {
  const [store] = useState<StoreApi<PreferencesState>>(() =>
    createPreferencesStore({ themeMode }),
  );

  const domSnapshotRef = useRef<Partial<PreferencesState> | null>(null);

  useEffect(() => {
    const domState = readDomState();
    domSnapshotRef.current = domState;
    store.setState((prev) => ({ ...prev, ...domState }));
  }, [store]);

  useEffect(() => {
    let firstCall = true;

    const unsubscribe = store.subscribe((currentState, previousState) => {
      if (firstCall) {
        firstCall = false;
        return;
      }

      for (const storeKey of PERSISTABLE_KEYS) {
        const newValue = currentState[storeKey];
        const oldValue = previousState[storeKey];
        const configKey = PERSISTABLE_KEYS_MAP[storeKey];

        if (
          configKey &&
          newValue !== oldValue &&
          typeof newValue === "string"
        ) {
          persistPreference(configKey, newValue);
        }
      }
    });

    return unsubscribe;
  }, [store]);

  useEffect(() => {
    // 跨标签页同步主题：A 标签切换后 B 标签无需刷新即可跟随
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("uniplate-preferences");
    let first = true;

    const unsubscribe = store.subscribe((currentState, previousState) => {
      if (first) {
        first = false;
        return;
      }
      if (currentState.themeMode !== previousState.themeMode) {
        channel.postMessage({ themeMode: currentState.themeMode });
      }
    });

    channel.onmessage = (event: MessageEvent<{ themeMode?: string }>) => {
      const mode = event.data?.themeMode;
      if (
        typeof mode === "string" &&
        (THEME_MODE_VALUES as readonly string[]).includes(mode) &&
        store.getState().themeMode !== mode
      ) {
        store.setState({ themeMode: mode as PreferencesState["themeMode"] });
      }
    };

    return () => {
      unsubscribe();
      channel.close();
    };
  }, [store]);

  useEffect(() => {
    let unsubscribeMedia: (() => void) | undefined;

    const applyFromMode = (mode: PreferencesState["themeMode"]) => {
      unsubscribeMedia?.();
      const resolved = applyThemeMode(mode);
      store.setState((prev) => ({ ...prev, resolvedThemeMode: resolved }));

      if (mode === "system") {
        unsubscribeMedia = subscribeToSystemTheme(() => {
          const next = applyThemeMode("system");
          store.setState((prev) => ({ ...prev, resolvedThemeMode: next }));
        });
      }
    };

    const startMode =
      domSnapshotRef.current?.themeMode ?? store.getState().themeMode;
    applyFromMode(startMode);

    const unsubscribeStore = store.subscribe((s, p) => {
      if (s.themeMode !== p.themeMode) applyFromMode(s.themeMode);
    });

    return () => {
      unsubscribeMedia?.();
      unsubscribeStore();
    };
  }, [store]);

  return (
    <PreferencesStoreContext.Provider value={store}>
      {children}
    </PreferencesStoreContext.Provider>
  );
};

export const usePreferencesStore = <T,>(
  selector: (state: PreferencesState) => T,
): T => {
  const store = useContext(PreferencesStoreContext);
  if (!store) throw new Error("Missing PreferencesStoreProvider");
  return useStore(store, selector);
};
