import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import {
  decideAccess,
  isProtectedPath,
  sanitizeNextPath,
} from '../auth/access';
import { getSupabasePublicConfig, hasSupabasePublicConfig } from './env';

function redirectWithCookies(url: URL, source: NextResponse): NextResponse {
  const target = NextResponse.redirect(url);
  source.cookies.getAll().forEach((cookie) => target.cookies.set(cookie));
  return target;
}

function loginRedirect(
  request: NextRequest,
  source: NextResponse,
  error?: string,
  next: string = `${request.nextUrl.pathname}${request.nextUrl.search}`
): NextResponse {
  const target = request.nextUrl.clone();
  target.pathname = '/login';
  target.search = '';
  target.searchParams.set('next', sanitizeNextPath(next));
  if (error) target.searchParams.set('error', error);
  return redirectWithCookies(target, source);
}

/**
 * Refresh the Supabase cookie session and enforce route access. Protected
 * routes fail closed when the public Supabase configuration is missing.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  let response = NextResponse.next({ request });

  if (!hasSupabasePublicConfig()) {
    if (isProtectedPath(path)) {
      return loginRedirect(request, response, 'configuration');
    }
    return response;
  }

  const { url, anonKey } = getSupabasePublicConfig();
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options);
        });
      },
    },
  });

  let user = null;
  try {
    const result = await supabase.auth.getUser();
    user = result.data.user;
  } catch {
    user = null;
  }

  const decision = decideAccess(path, user !== null, request.nextUrl.search);
  if (decision.kind === 'login') {
    return loginRedirect(request, response, undefined, decision.next);
  }
  if (decision.kind === 'authenticated') {
    return redirectWithCookies(new URL(decision.path, request.url), response);
  }

  return response;
}
