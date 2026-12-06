import { NextResponse } from 'next/server';

import { getVapidConfig, getVapidPublicKey, hasVapidConfig } from '@/lib/push/vapid';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  if (!hasVapidConfig()) {
    return NextResponse.json(
      { error: 'push-not-configured' },
      { status: 503, headers: { 'cache-control': 'no-store' } }
    );
  }

  const publicKey = getVapidPublicKey();
  if (!publicKey) {
    return NextResponse.json(
      { error: 'push-not-configured' },
      { status: 503, headers: { 'cache-control': 'no-store' } }
    );
  }

  // Validate the full server configuration without ever returning the private
  // key or subject.
  getVapidConfig();

  return NextResponse.json(
    { publicKey },
    { headers: { 'cache-control': 'no-store' } }
  );
}
