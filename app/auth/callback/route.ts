import { NextResponse, type NextRequest } from 'next/server';

import { sanitizeNextPath } from '@/lib/auth/access';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const next = sanitizeNextPath(url.searchParams.get('next'));

  if (code) {
    try {
      const supabase = await createClient();
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        return NextResponse.redirect(new URL(next, url.origin));
      }
    } catch {
      // Fall through to the login error.
    }
  }

  return NextResponse.redirect(
    new URL('/login?error=callback', url.origin)
  );
}
