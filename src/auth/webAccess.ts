import { useEffect, useState } from 'react';
import { createAuthClient } from 'better-auth/client';
import { adminClient } from 'better-auth/client/plugins';
import { NETDISK_CLIENT_ONLY_MESSAGE } from '../../shared/netdiskPolicy';
import { isTauriRuntime } from '../transport/proxyClient';

export interface WebAuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  netdiskAllowed: boolean;
  banned: boolean;
  createdAt?: string;
}

export interface WebAccessState {
  loaded: boolean;
  isDesktopClient: boolean;
  authenticated: boolean;
  authConfigured: boolean;
  needsBootstrap: boolean;
  user: WebAuthUser | null;
  isAdmin: boolean;
  canUseWebNetdisk: boolean;
  appDownloadUrl: string;
}

export const WEB_NETDISK_CLIENT_ONLY_TAG = '[NETDISK_CLIENT_ONLY]';

export function makeWebNetdiskClientOnlyError(message = NETDISK_CLIENT_ONLY_MESSAGE): Error {
  return new Error(`${WEB_NETDISK_CLIENT_ONLY_TAG} ${message}`);
}

export function isWebNetdiskClientOnlyError(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return (
    msg.includes(WEB_NETDISK_CLIENT_ONLY_TAG) ||
    msg.includes('NETDISK_CLIENT_ONLY') ||
    /仅对授权用户开放|请下载客户端\s*App/i.test(msg)
  );
}

export function stripWebNetdiskClientOnlyTag(msg: string): string {
  return (msg || '').replace(/^\[NETDISK_CLIENT_ONLY\]\s*/i, '').trim();
}

function getEnvDownloadUrl(): string {
  try {
    return (import.meta.env?.VITE_APP_DOWNLOAD_URL || '').trim();
  } catch {
    return '';
  }
}

function isUnitTestMode(): boolean {
  try {
    return import.meta.env?.MODE === 'test';
  } catch {
    return false;
  }
}

function createInitialAccessState(): WebAccessState {
  const desktop = isTauriRuntime();
  if (desktop) {
    return {
      loaded: true,
      isDesktopClient: true,
      authenticated: false,
      authConfigured: false,
      needsBootstrap: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: true,
      appDownloadUrl: getEnvDownloadUrl(),
    };
  }
  const inUnitTest = isUnitTestMode();
  return {
    loaded: inUnitTest,
    isDesktopClient: false,
    authenticated: false,
    authConfigured: true,
    needsBootstrap: false,
    user: null,
    isAdmin: false,
    canUseWebNetdisk: inUnitTest,
    appDownloadUrl: getEnvDownloadUrl(),
  };
}

let currentState: WebAccessState = createInitialAccessState();
const listeners = new Set<() => void>();
let inFlightRefresh: Promise<WebAccessState> | null = null;

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function setWebAccessState(next: WebAccessState): void {
  currentState = next;
  notifyListeners();
}

export function getWebAccessState(): WebAccessState {
  if (isTauriRuntime() && !currentState.isDesktopClient) {
    currentState = createInitialAccessState();
  }
  return currentState;
}

export function isWebNetdiskAllowed(): boolean {
  if (isTauriRuntime()) return true;
  return currentState.canUseWebNetdisk;
}

export function setWebAccessStateForTest(patch: Partial<WebAccessState> | null): void {
  if (patch === null) {
    setWebAccessState(createInitialAccessState());
    return;
  }
  setWebAccessState({
    ...currentState,
    ...patch,
  });
}

export function subscribeWebAccess(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWebAccess(): WebAccessState {
  const [state, setState] = useState<WebAccessState>(() => getWebAccessState());

  useEffect(() => {
    setState(getWebAccessState());
    return subscribeWebAccess(() => {
      setState(getWebAccessState());
    });
  }, []);

  return state;
}

let cachedAuthClient: ReturnType<typeof createAuthClient> | null = null;

function getAuthClient() {
  if (!cachedAuthClient) {
    cachedAuthClient = createAuthClient({
      basePath: '/api/auth',
      plugins: [adminClient()],
    });
  }
  return cachedAuthClient;
}

export async function refreshWebAccessStatus(): Promise<WebAccessState> {
  if (isTauriRuntime()) {
    const desktopState = createInitialAccessState();
    setWebAccessState(desktopState);
    return desktopState;
  }

  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const res = await fetch('/api/access/status', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        authenticated?: boolean;
        authConfigured?: boolean;
        needsBootstrap?: boolean;
        user?: WebAuthUser | null;
        isAdmin?: boolean;
        canUseWebNetdisk?: boolean;
        appDownloadUrl?: string;
      };
      const next: WebAccessState = {
        loaded: true,
        isDesktopClient: false,
        authenticated: Boolean(data.authenticated),
        authConfigured: data.authConfigured !== false,
        needsBootstrap: Boolean(data.needsBootstrap),
        user: data.user || null,
        isAdmin: Boolean(data.isAdmin),
        canUseWebNetdisk: Boolean(data.canUseWebNetdisk),
        appDownloadUrl: (data.appDownloadUrl || '').trim() || getEnvDownloadUrl(),
      };
      setWebAccessState(next);
      return next;
    } catch {
      const fallback: WebAccessState = {
        ...currentState,
        loaded: true,
        isDesktopClient: false,
        authenticated: false,
        user: null,
        isAdmin: false,
        canUseWebNetdisk: false,
      };
      setWebAccessState(fallback);
      return fallback;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

function mapBetterAuthError(code?: string, message?: string): string {
  const c = (code || '').toUpperCase();
  if (c.includes('INVALID_EMAIL_OR_PASSWORD') || c.includes('INVALID_CREDENTIALS')) {
    return '邮箱或密码错误';
  }
  if (c.includes('BANNED') || /banned/i.test(message || '')) {
    return '该账号已被禁用，请联系管理员';
  }
  if (c.includes('TOO_MANY_REQUESTS')) {
    return '尝试过于频繁，请稍后再试';
  }
  return message || '登录失败，请检查账号密码';
}

export async function signInWebAccount(
  email: string,
  password: string
): Promise<WebAccessState> {
  if (isTauriRuntime()) return getWebAccessState();
  const res = await getAuthClient().signIn.email({
    email: email.trim().toLowerCase(),
    password,
  });
  if (res.error) {
    throw new Error(mapBetterAuthError(res.error.code, res.error.message));
  }
  return refreshWebAccessStatus();
}

export async function signOutWebAccount(): Promise<WebAccessState> {
  if (isTauriRuntime()) return getWebAccessState();
  try {
    await getAuthClient().signOut();
  } catch {
    // fallback direct sign-out
    await fetch('/api/auth/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => {});
  }
  return refreshWebAccessStatus();
}

export async function bootstrapWebAdmin(payload: {
  name: string;
  email: string;
  password: string;
}): Promise<WebAccessState> {
  const res = await fetch('/api/admin/bootstrap', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `初始化失败 (HTTP ${res.status})`);
  }
  return refreshWebAccessStatus();
}

export async function adminListUsers(): Promise<{
  users: WebAuthUser[];
  appDownloadUrl: string;
}> {
  const res = await fetch('/api/admin/users', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as {
    users?: WebAuthUser[];
    appDownloadUrl?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `获取用户列表失败 (HTTP ${res.status})`);
  }
  return {
    users: Array.isArray(data.users) ? data.users : [],
    appDownloadUrl: (data.appDownloadUrl || '').trim(),
  };
}

export async function adminCreateUser(payload: {
  name: string;
  email: string;
  password: string;
  role: 'user' | 'admin';
  netdiskAllowed: boolean;
}): Promise<WebAuthUser> {
  const res = await fetch('/api/admin/users', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    user?: WebAuthUser;
    error?: string;
  };
  if (!res.ok || !data.user) {
    throw new Error(data.error || `创建用户失败 (HTTP ${res.status})`);
  }
  return data.user;
}

export async function adminUpdateUser(payload: {
  userId: string;
  name?: string;
  role?: 'user' | 'admin';
  netdiskAllowed?: boolean;
  banned?: boolean;
  password?: string;
}): Promise<WebAuthUser> {
  const res = await fetch('/api/admin/users', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    user?: WebAuthUser;
    error?: string;
  };
  if (!res.ok || !data.user) {
    throw new Error(data.error || `更新用户失败 (HTTP ${res.status})`);
  }
  return data.user;
}

export async function adminDeleteUser(userId: string): Promise<void> {
  const res = await fetch(`/api/admin/users?id=${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `删除用户失败 (HTTP ${res.status})`);
  }
}

export async function adminSaveAppDownloadUrl(appDownloadUrl: string): Promise<string> {
  const res = await fetch('/api/admin/settings', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appDownloadUrl }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    appDownloadUrl?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `保存下载地址失败 (HTTP ${res.status})`);
  }
  const saved = (data.appDownloadUrl || '').trim();
  setWebAccessState({
    ...currentState,
    appDownloadUrl: saved || getEnvDownloadUrl(),
  });
  return saved;
}
