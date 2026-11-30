import { Capacitor } from "@capacitor/core";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";
const ACCESS_KEY = "fc_mobile_access";
const REFRESH_KEY = "fc_mobile_refresh";

type Tokens = { accessToken: string; refreshToken: string };
let accessTokenMemory: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;

function nativeApiUrl(path: string): string {
  if (!API_BASE || !/^https:\/\//i.test(API_BASE)) {
    throw new Error("FutureChange mobile API is not configured with a production HTTPS address yet.");
  }
  return `${API_BASE.replace(/\/$/, "")}${path}`;
}

async function secureGet(key: string): Promise<string | null> {
  try { return (await SecureStoragePlugin.get({ key })).value; }
  catch { return null; }
}

async function saveTokens(tokens: Tokens): Promise<void> {
  await SecureStoragePlugin.set({ key: ACCESS_KEY, value: tokens.accessToken });
  await SecureStoragePlugin.set({ key: REFRESH_KEY, value: tokens.refreshToken });
  accessTokenMemory = tokens.accessToken;
}

async function clearTokens(): Promise<void> {
  accessTokenMemory = null;
  await Promise.all([
    SecureStoragePlugin.remove({ key: ACCESS_KEY }).catch(() => undefined),
    SecureStoragePlugin.remove({ key: REFRESH_KEY }).catch(() => undefined)
  ]);
}

async function refreshTokens(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = await secureGet(REFRESH_KEY);
    if (!refreshToken) return false;
    const response = await fetch(nativeApiUrl("/auth/mobile/refresh"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken })
    });
    if (!response.ok) {
      await clearTokens();
      return false;
    }
    const tokens = await response.json() as Tokens;
    await saveTokens(tokens);
    return true;
  })();
  try { return await refreshInFlight; }
  finally { refreshInFlight = null; }
}

async function nativeFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = nativeApiUrl(path);
  if (path === "/auth/login") {
    const login = await fetch(nativeApiUrl("/auth/mobile/login"), init);
    if (!login.ok) return login;
    const data = await login.json();
    await saveTokens(data);
    const { accessToken: _access, refreshToken: _refresh, ...publicData } = data;
    return new Response(JSON.stringify(publicData), { status: login.status, headers: { "Content-Type": "application/json" } });
  }
  if (path === "/auth/logout") {
    const refreshToken = await secureGet(REFRESH_KEY);
    if (refreshToken) {
      await fetch(nativeApiUrl("/auth/mobile/logout"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken })
      }).catch(() => undefined);
    }
    await clearTokens();
    return new Response(null, { status: 204 });
  }

  let token = accessTokenMemory ?? await secureGet(ACCESS_KEY);
  const perform = (bearer: string | null) => fetch(url, {
    ...init,
    credentials: "omit",
    headers: { ...(init.headers as Record<string, string> | undefined), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }
  });
  let response = await perform(token);
  if (response.status === 401 && await refreshTokens()) {
    token = accessTokenMemory;
    response = await perform(token);
  }
  return response;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (Capacitor.isNativePlatform()) return nativeFetch(path, init);
  return fetch(`${API_BASE}${path}`, { ...init, credentials: "include" });
}
