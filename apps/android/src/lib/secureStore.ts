import * as SecureStore from "expo-secure-store";
import type { KeyValueStore } from "./secureStorage";

/** Android Keystore-backed key/value store (web: `secureStore.web.ts`). */
export const secureStore: KeyValueStore = SecureStore;
