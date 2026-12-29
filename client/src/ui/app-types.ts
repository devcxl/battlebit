import type { User } from '../auth/api';

export type HealthState = 'checking' | 'ok' | 'unavailable';
export type AuthState =
  | { status: 'checking' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User };
export type AuthMode = 'login' | 'register';
