export interface User {
  id: string;
  nickname: string;
  preferredClass: string;
}

export interface ServerInfo {
  id: string;
  map: string;
  mode: string;
  players: number;
  maxPlayers: number;
  status: string;
  queue: number;
}

export interface SessionResponse {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
  user: User;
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
  return data;
}

async function doRefresh(): Promise<SessionResponse | null> {
  try {
    const res = await request('/api/auth/refresh', { method: 'POST' });
    if (res.status === 401 || res.status === 403) {
      setAccessToken(null);
      return null;
    }
    if (!res.ok) throw await toApiError(res);
    const data: unknown = await res.json();
    if (!isSession(data)) {
      setAccessToken(null);
      return null;
    }
    setAccessToken(data.accessToken);
    return data;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      setAccessToken(null);
      return null;
    }
    throw err;
  }
}

export function refreshSession(): Promise<SessionResponse | null> {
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
  if (!res.ok) throw await toApiError(res);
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
    typeof s.queue === 'number'
  );
}

export async function fetchServers(): Promise<ServerInfo[]> {
  let res = await request('/api/servers');
  if (res.status === 401) {
    const refreshed = await refreshSession();
    if (!refreshed) throw new ApiError(401, 'unauthorized');
    res = await request('/api/servers');
  }
  if (!res.ok) throw await toApiError(res);
  const data = (await res.json()) as { servers?: unknown };
  if (!Array.isArray(data.servers) || !data.servers.every(isServer)) {
    throw new ApiError(500, 'invalid response');
  }
  return data.servers;
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.code;
  if (err instanceof Error && err.message) return err.message;
  return 'request failed';
}
