import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";

/** The session token lives only in the iOS Keychain / Android Keystore, on this device. */
const TOKEN = "labbio.session";
const opts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const tokenStore = {
  get: () => SecureStore.getItemAsync(TOKEN, opts),
  set: (v: string) => SecureStore.setItemAsync(TOKEN, v, opts),
  clear: () => SecureStore.deleteItemAsync(TOKEN, opts),
};

/** Plain preferences (language, theme, chosen account). Never secrets. */
export const prefs = {
  get: (k: "locale" | "theme" | "account" | "biometric" | "rtlTried") => AsyncStorage.getItem(`labbio.${k}`).catch(() => null),
  set: (k: "locale" | "theme" | "account" | "biometric" | "rtlTried", v: string) => AsyncStorage.setItem(`labbio.${k}`, v).catch(() => undefined),
};
