/**
 * Pure route-access helpers shared by middleware and server pages.
 *
 * These functions never inspect cookies or sessions; they only classify paths
 * and sanitize the post-login `next` destination so an attacker cannot turn the
 * login flow into an open redirect.
 */

export const DEFAULT_AUTHENTICATED_PATH = '/dashboard';

const PROTECTED_PATHS = ['/dashboard', '/monitoring'] as const;
const AUTH_PATHS = ['/login', '/register'] as const;

function matchesPath(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PATHS.some((path) => matchesPath(pathname, path));
}

export function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.some((path) => matchesPath(pathname, path));
}

/**
 * Accept only a local absolute path. Protocol-relative URLs, absolute URLs,
 * backslash tricks, control characters, and auth pages themselves are rejected.
 */
export function sanitizeNextPath(
  candidate: unknown,
  fallback: string = DEFAULT_AUTHENTICATED_PATH
): string {
  if (typeof candidate !== 'string') return fallback;
  const value = candidate.trim();
  if (
    value.length === 0 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  if (decoded.startsWith('//') || decoded.includes('\\')) return fallback;

  try {
    const parsed = new URL(value, 'http://smc.invalid');
    if (parsed.origin !== 'http://smc.invalid') return fallback;
    if (isAuthPath(parsed.pathname)) return fallback;
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!path.startsWith('/') || path.startsWith('//')) return fallback;
    return path;
  } catch {
    return fallback;
  }
}

export function loginPathFor(
  pathname: string,
  search: string = '',
  fallback: string = DEFAULT_AUTHENTICATED_PATH
): string {
  const target = sanitizeNextPath(`${pathname}${search}`, fallback);
  return `/login?next=${encodeURIComponent(target)}`;
}

/**
 * Pure access decision for one request.
 *
 * `isAuthenticated` must come from a verified server-side session. A missing or
 * expired session is represented as `false`, so protected paths fail closed to
 * the login page while public and auth paths keep their existing behaviour.
 */
export type AccessDecision =
  | { kind: 'allow' }
  | { kind: 'login'; next: string }
  | { kind: 'authenticated'; path: string };

export function decideAccess(
  pathname: string,
  isAuthenticated: boolean,
  search: string = ''
): AccessDecision {
  if (!isAuthenticated && isProtectedPath(pathname)) {
    return { kind: 'login', next: sanitizeNextPath(`${pathname}${search}`) };
  }
  if (isAuthenticated && isAuthPath(pathname)) {
    return { kind: 'authenticated', path: DEFAULT_AUTHENTICATED_PATH };
  }
  return { kind: 'allow' };
}
