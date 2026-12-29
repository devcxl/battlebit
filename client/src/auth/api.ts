import { STORAGE_KEYS } from '../state/storage';

export interface User {
  id: string;
  nickname: string;
  preferredClass: string;
}

export interface SessionResponse {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
  user: User;
}

export interface ServerInfo {
  id: string;
  map: string;
  mode: string;
  players: number;
  maxPlayers: number;
  status: string;
  queue: number;
  bots?: number;
}

export interface IdentityInfo {
  provider: string;
  hasPassword?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let accessToken: string | null = null;
let refreshInFlight: Promise<SessionResponse | null> | null = null;

export const AUTH_SESSION_HINT_KEY = STORAGE_KEYS.authSessionHint;

function hasSessionHint(): boolean {
  try {
    return globalThis.localStorage?.getItem(AUTH_SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSessionHint(hasSession: boolean): void {
  try {
    if (hasSession) globalThis.localStorage?.setItem(AUTH_SESSION_HINT_KEY, '1');
    else globalThis.localStorage?.removeItem(AUTH_SESSION_HINT_KEY);
  } catch {
    // Storage can be unavailable (private mode / sandbox); refresh still works when called explicitly.
  }
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string | null;
}

async function request(path: string, options: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const token = options.token === undefined ? accessToken : options.token;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return fetch(path, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

async function toApiError(res: Response): Promise<ApiError> {
  let code = 'request failed';
  try {
    const data: unknown = await res.json();
    if (data && typeof data === 'object' && 'error' in data) {
      const err = (data as { error?: unknown }).error;
      if (typeof err === 'string' && err) code = err;
    }
  } catch {
    // Non-JSON error body.
  }
  return new ApiError(res.status, code);
}

function isUser(value: unknown): value is User {
  if (!value || typeof value !== 'object') return false;
  const u = value as Record<string, unknown>;
  return typeof u.id === 'string' && typeof u.nickname === 'string';
}

function isSession(value: unknown): value is SessionResponse {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return typeof s.accessToken === 'string' && isUser(s.user);
}

export async function register(username: string, password: string, nickname: string): Promise<User> {
  const res = await request('/api/auth/register', {
    method: 'POST',
    body: { username, password, nickname },
  });
  if (!res.ok) throw await toApiError(res);
  const data = (await res.json()) as { user?: unknown };
  if (!isUser(data.user)) throw new ApiError(500, 'invalid response');
  return data.user;
}

export async function login(username: string, password: string): Promise<SessionResponse> {
  const res = await request('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  if (!res.ok) throw await toApiError(res);
  const data: unknown = await res.json();
  if (!isSession(data)) throw new ApiError(500, 'invalid response');
  setAccessToken(data.accessToken);
  setSessionHint(true);
  return data;
}

async function doRefresh(): Promise<SessionResponse | null> {
  try {
    const res = await request('/api/auth/refresh', { method: 'POST' });
    if (res.status === 401 || res.status === 403) {
      setAccessToken(null);
      setSessionHint(false);
      return null;
    }
    if (!res.ok) throw await toApiError(res);
    const data: unknown = await res.json();
    if (!isSession(data)) {
      setAccessToken(null);
      setSessionHint(false);
      return null;
    }
    setAccessToken(data.accessToken);
    setSessionHint(true);
    return data;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      setAccessToken(null);
      setSessionHint(false);
      return null;
    }
    throw err;
  }
}

export function refreshSession(): Promise<SessionResponse | null> {
  // Expected-anonymous first visits must not POST /api/auth/refresh (browser
  // logs a red 401 console error even though fetch handles it). We only try
  // refresh when a previous login/refresh in this browser recorded a hint.
  if (!hasSessionHint()) {
    return Promise.resolve(null);
  }
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function logout(): Promise<void> {
  const res = await request('/api/auth/logout', { method: 'POST' });
  setAccessToken(null);
  if (!res.ok) {
    if (res.status === 401) setSessionHint(false);
    throw await toApiError(res);
  }
  setSessionHint(false);
}

export async function fetchMe(): Promise<User> {
  let res = await request('/api/me');
  if (res.status === 401) {
    const refreshed = await refreshSession();
    if (!refreshed) throw new ApiError(401, 'unauthorized');
    res = await request('/api/me');
  }
  if (!res.ok) throw await toApiError(res);
  const data: unknown = await res.json();
  if (!isUser(data)) throw new ApiError(500, 'invalid response');
  return data;
}

async function requestWithRefresh(path: string, options: RequestOptions = {}): Promise<Response> {
  let res = await request(path, options);
  if (res.status === 401) {
    const refreshed = await refreshSession();
    if (!refreshed) throw new ApiError(401, 'unauthorized');
    res = await request(path, options);
  }
  return res;
}

export async function exchangeOAuthCode(code: string): Promise<SessionResponse> {
  const res = await request('/api/auth/oauth/exchange', {
    method: 'POST',
    body: { code },
    token: null,
  });
  if (!res.ok) throw await toApiError(res);
  const data: unknown = await res.json();
  if (!isSession(data)) throw new ApiError(500, 'invalid response');
  setAccessToken(data.accessToken);
  setSessionHint(true);
  return data;
}

export async function fetchIdentities(): Promise<IdentityInfo[]> {
  const res = await requestWithRefresh('/api/me/identities');
  if (!res.ok) throw await toApiError(res);
  const data = (await res.json()) as { identities?: unknown };
  if (!Array.isArray(data.identities)) throw new ApiError(500, 'invalid response');
  const out: IdentityInfo[] = [];
  for (const item of data.identities) {
    if (!item || typeof item !== 'object') throw new ApiError(500, 'invalid response');
    const rec = item as Record<string, unknown>;
    if (typeof rec.provider !== 'string') throw new ApiError(500, 'invalid response');
    out.push({
      provider: rec.provider,
      hasPassword: typeof rec.hasPassword === 'boolean' ? rec.hasPassword : undefined,
    });
  }
  return out;
}

export async function beginOAuthBind(provider: string, redirectUri: string): Promise<string> {
  const res = await requestWithRefresh(`/api/me/identities/${encodeURIComponent(provider)}/bind`, {
    method: 'POST',
    body: { redirectUri },
  });
  if (!res.ok) throw await toApiError(res);
  const data = (await res.json()) as { authorizeUrl?: unknown };
  if (typeof data.authorizeUrl !== 'string' || !data.authorizeUrl) {
    throw new ApiError(500, 'invalid response');
  }
  return data.authorizeUrl;
}

export async function unlinkOAuth(provider: string): Promise<void> {
  const res = await requestWithRefresh(`/api/me/identities/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await toApiError(res);
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await requestWithRefresh('/api/me/password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  });
  if (!res.ok) throw await toApiError(res);
}

export async function resetPasswordWithOAuth(newPassword: string): Promise<void> {
  const res = await requestWithRefresh('/api/auth/reset-password', {
    method: 'POST',
    body: { newPassword },
  });
  if (!res.ok) throw await toApiError(res);
}

function isServer(value: unknown): value is ServerInfo {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    typeof s.map === 'string' &&
    typeof s.mode === 'string' &&
    typeof s.players === 'number' &&
    typeof s.maxPlayers === 'number' &&
    typeof s.status === 'string' &&
    typeof s.queue === 'number' &&
    (s.bots === undefined || typeof s.bots === 'number')
  );
}

export async function fetchServers(): Promise<ServerInfo[]> {
  const res = await requestWithRefresh('/api/servers');
  if (!res.ok) throw await toApiError(res);
  const data = (await res.json()) as { servers?: unknown };
  if (!Array.isArray(data.servers) || !data.servers.every(isServer)) {
    throw new ApiError(500, 'invalid response');
  }
  return data.servers;
}

const errorMessages: Record<string, string> = {
  invalid_code: '登录码无效或已过期，请重新登录',
  oauth_denied: '已取消 GitHub 授权',
  oauth_failed: 'GitHub 登录失败，请重试',
  identity_taken: '该 GitHub 账号已绑定其他用户',
  oauth_login_required: '请先通过 GitHub 登录后再重设密码',
  identity_not_found: '尚未绑定该登录方式',
  last_identity: '至少保留一种登录方式',
  invalid_redirect_uri: '回调地址不在白名单中',
  oauth_not_configured: 'GitHub 登录尚未配置',
  no_local_identity: '当前账号没有本地密码身份',
};

export function oauthErrorText(code: string): string {
  return errorMessages[code] ?? code;
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return oauthErrorText(err.code);
  if (err instanceof Error && err.message) return err.message;
  return 'request failed';
}

export interface MatchStatsSummary {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  kills: number;
  deaths: number;
  kd: number;
  score: number;
  captures: number;
}

export interface RecentMatch {
  matchId: string;
  map: string;
  mode: string;
  winner: number;
  reason: string;
  result: 'win' | 'loss' | 'draw' | string;
  blueTickets: number;
  redTickets: number;
  durationMs: number;
  startedAt: string;
  endedAt: string;
  team: number;
  class: string;
  kills: number;
  deaths: number;
  score: number;
  captures: number;
}

export interface PlayerStats {
  userId: string;
  nickname: string;
  summary: MatchStatsSummary;
  recentMatches: RecentMatch[];
}

function isPlayerStats(value: unknown): value is PlayerStats {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  if (typeof s.userId !== 'string' || typeof s.nickname !== 'string') return false;
  if (!s.summary || typeof s.summary !== 'object') return false;
  if (!Array.isArray(s.recentMatches)) return false;
  return true;
}

async function fetchStats(path: string, requireAuth: boolean): Promise<PlayerStats> {
  const res = requireAuth ? await requestWithRefresh(path) : await request(path);
  if (!res.ok) throw await toApiError(res);
  const data: unknown = await res.json();
  if (!isPlayerStats(data)) throw new ApiError(500, 'invalid response');
  return data;
}

export function fetchMyStats(): Promise<PlayerStats> {
  return fetchStats('/api/me/stats', true);
}

export function fetchPlayerStats(userId: string): Promise<PlayerStats> {
  return fetchStats(`/api/players/${encodeURIComponent(userId)}/stats`, false);
}
