'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { sanitizeNextPath } from '@/lib/auth/access';
import type { AuthActionState } from '@/lib/auth/types';
import { createClient } from '@/lib/supabase/server';

const CONFIGURATION_ERROR =
  'Authentication is not configured. Contact the site administrator.';

interface HeaderReader {
  get(name: string): string | null;
}

function readField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

function requestOrigin(headerReader: HeaderReader): string | null {
  const origin = headerReader.get('origin');
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to forwarded host information.
    }
  }

  const host =
    headerReader.get('x-forwarded-host') ?? headerReader.get('host');
  if (!host) return null;
  const protocol =
    (headerReader.get('x-forwarded-proto') ?? 'http').split(',')[0].trim();
  return `${protocol === 'https' ? 'https' : 'http'}://${host}`;
}

function signUpErrorMessage(message: string): string {
  const normalized = message.toLowerCase();
  if (normalized.includes('already') && normalized.includes('registered')) {
    return 'An account with this email already exists. Try signing in.';
  }
  if (normalized.includes('password')) {
    return 'The password does not meet the authentication requirements.';
  }
  return 'Could not create the account. Check the details and try again.';
}

export async function signInAction(
  _previousState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const email = readField(formData, 'email').trim();
  const password = readField(formData, 'password');
  const next = sanitizeNextPath(formData.get('next'));

  if (email.length === 0 || password.length === 0) {
    return { error: 'Email and password are required.' };
  }

  let supabase;
  try {
    supabase = await createClient();
  } catch {
    return { error: CONFIGURATION_ERROR };
  }

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    return { error: 'Email or password is incorrect.' };
  }

  redirect(next);
}

export async function signUpAction(
  _previousState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const email = readField(formData, 'email').trim();
  const password = readField(formData, 'password');
  const confirmPassword = readField(formData, 'confirmPassword');
  const next = sanitizeNextPath(formData.get('next'));

  if (email.length === 0) {
    return { error: 'Email is required.' };
  }
  if (password.length < 8) {
    return { error: 'Password must be at least 8 characters.' };
  }
  if (password !== confirmPassword) {
    return { error: 'Passwords do not match.' };
  }

  let supabase;
  try {
    supabase = await createClient();
  } catch {
    return { error: CONFIGURATION_ERROR };
  }

  const headerReader = await headers();
  const origin = requestOrigin(headerReader);
  const emailRedirectTo = origin
    ? `${origin}/auth/callback?next=${encodeURIComponent(next)}`
    : undefined;

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    return { error: signUpErrorMessage(error.message) };
  }
  if (data.session) {
    redirect(next);
  }

  return {
    error: null,
    notice: 'Check your email to confirm the account before signing in.',
  };
}

export async function signOutAction(): Promise<void> {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut();
  } catch {
    // Clearing the session is best-effort; always return to the login page.
  }
  redirect('/login');
}
