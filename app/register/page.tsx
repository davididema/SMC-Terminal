import { redirect } from 'next/navigation';

import { AuthForm } from '@/components/AuthForm';
import { signUpAction } from '@/app/auth/actions';
import { sanitizeNextPath } from '@/lib/auth/access';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface RegisterPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function RegisterPage({ searchParams }: RegisterPageProps) {
  const params = await searchParams;
  const next = sanitizeNextPath(first(params.next));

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
      <AuthForm mode="register" action={signUpAction} next={next} />
    </main>
  );
}
