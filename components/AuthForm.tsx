'use client';

import Link from 'next/link';
import React, { useActionState } from 'react';
import { useFormStatus } from 'react-dom';

import type { AuthAction } from '@/lib/auth/types';

interface AuthFormProps {
  mode: 'login' | 'register';
  action: AuthAction;
  next: string;
  initialError?: string | null;
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="auth-submit" disabled={pending}>
      {pending ? 'PLEASE WAIT…' : label}
    </button>
  );
}

export function AuthForm({
  mode,
  action,
  next,
  initialError = null,
}: AuthFormProps) {
  const [state, formAction] = useActionState(action, {
    error: initialError,
    notice: null,
  });
  const isRegister = mode === 'register';

  return (
    <div className="auth-card">
      <div className="auth-brand">
        <div className="brand-logo-icon" aria-hidden="true">
          SMC
        </div>
        <span className="brand-title">SMC TERMINAL</span>
      </div>

      <div className="auth-heading">
        <h1>{isRegister ? 'CREATE ACCOUNT' : 'SIGN IN'}</h1>
        <p>
          {isRegister
            ? 'Create an account to save your monitored market pairs.'
            : 'Sign in to access the terminal and your monitoring configuration.'}
        </p>
      </div>

      <form action={formAction} className="auth-form">
        <input type="hidden" name="next" value={next} />

        {state.error ? (
          <div className="auth-alert auth-alert-error" role="alert">
            {state.error}
          </div>
        ) : null}
        {state.notice ? (
          <div className="auth-alert auth-alert-notice" role="status">
            {state.notice}
          </div>
        ) : null}

        <label className="auth-field" htmlFor={`auth-${mode}-email`}>
          <span>Email</span>
          <input
            id={`auth-${mode}-email`}
            name="email"
            type="email"
            autoComplete="email"
            required
          />
        </label>

        <label className="auth-field" htmlFor={`auth-${mode}-password`}>
          <span>Password</span>
          <input
            id={`auth-${mode}-password`}
            name="password"
            type="password"
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            minLength={isRegister ? 8 : undefined}
            required
          />
        </label>

        {isRegister ? (
          <label className="auth-field" htmlFor={`auth-${mode}-confirm-password`}>
            <span>Confirm password</span>
            <input
              id={`auth-${mode}-confirm-password`}
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
            />
          </label>
        ) : null}

        <SubmitButton label={isRegister ? 'CREATE ACCOUNT' : 'SIGN IN'} />
      </form>

      <p className="auth-switch">
        {isRegister ? 'Already have an account? ' : 'No account yet? '}
        <Link href={isRegister ? '/login' : '/register'}>
          {isRegister ? 'Sign in' : 'Create one'}
        </Link>
      </p>
    </div>
  );
}
