/**
 * Public Supabase configuration used by the browser, server, and middleware.
 *
 * Only the public URL and anonymous key belong here. The service-role key and
 * the database connection string must never be exposed through NEXT_PUBLIC_*.
 */

export const SUPABASE_URL_ENV = 'NEXT_PUBLIC_SUPABASE_URL' as const;
export const SUPABASE_ANON_KEY_ENV = 'NEXT_PUBLIC_SUPABASE_ANON_KEY' as const;

export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

export class SupabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseConfigurationError';
  }
}

export function parseSupabasePublicConfig(
  urlValue: unknown,
  anonKeyValue: unknown
): SupabasePublicConfig {
  if (typeof urlValue !== 'string' || urlValue.trim().length === 0) {
    throw new SupabaseConfigurationError(`${SUPABASE_URL_ENV} is not configured`);
  }
  if (typeof anonKeyValue !== 'string' || anonKeyValue.trim().length === 0) {
    throw new SupabaseConfigurationError(`${SUPABASE_ANON_KEY_ENV} is not configured`);
  }

  const rawUrl = urlValue.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SupabaseConfigurationError(`${SUPABASE_URL_ENV} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SupabaseConfigurationError(
      `${SUPABASE_URL_ENV} must use http or https`
    );
  }

  return { url: rawUrl, anonKey: anonKeyValue.trim() };
}

/**
 * Direct property access lets Next.js inline the two public variables in the
 * browser bundle. Never replace these with a dynamic env lookup.
 */
export function getSupabasePublicConfig(): SupabasePublicConfig {
  return parseSupabasePublicConfig(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
}

export function hasSupabasePublicConfig(
  env: Record<string, string | undefined> = process.env
): boolean {
  return (
    typeof env.NEXT_PUBLIC_SUPABASE_URL === 'string' &&
    env.NEXT_PUBLIC_SUPABASE_URL.trim().length > 0 &&
    typeof env.NEXT_PUBLIC_SUPABASE_ANON_KEY === 'string' &&
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim().length > 0
  );
}
