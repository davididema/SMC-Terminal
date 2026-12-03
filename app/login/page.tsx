import { redirect } from 'next/navigation';

import { AuthForm } from '@/components/AuthForm';
import { signInAction } from '@/app/auth/actions';
import { sanitizeNextPath } from '@/lib/auth/access';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const ERROR_MESSAGES: Record<string, string> = {
  configuration:
    'Authentication is not configured. Contact the site administrator.',
  callback: 'That authentication link is invalid or expired. Try signing in again.',
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const next = sanitizeNextPath(first(params.next));
  const errorCode = first(params.error);

  let signedIn = false;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    signedIn = data.user !== null;
  } catch {
    // A missing configuration is reported by the form action instead.
  }
  if (signedIn) redirect('/dashboard');

  return (
    <main className="auth-shell">
      <AuthForm
        mode="login"
        action={signInAction}
        next={next}
        initialError={errorCode ? ERROR_MESSAGES[errorCode] ?? null : null}
      />
    </main>
  );
}
