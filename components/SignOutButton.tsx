'use client';

import React from 'react';

import { signOutAction } from '@/app/auth/actions';

export function SignOutButton() {
  return (
    <form action={signOutAction} className="signout-form">
      <button type="submit" className="header-btn">
        SIGN OUT
      </button>
    </form>
  );
}
