import '../server-only';

import { createClient } from '../supabase/server';

/** Cookie-session identity for a route handler; never accepts a body user id. */
export async function requireRouteUserId(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error) return null;
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}
