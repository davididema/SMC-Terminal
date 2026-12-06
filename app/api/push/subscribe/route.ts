import { NextResponse } from 'next/server';

import { getPersistenceStore, hasPersistenceConfiguration } from '@/lib/persistence/server';
import { PersistenceValidationError } from '@/lib/persistence/validation';
import {
  PushHttpError,
  enforceSameOrigin,
  readJsonObject,
} from '@/lib/push/http';
import { requireRouteUserId } from '@/lib/push/route-auth';
import { registerPushSubscription } from '@/lib/push/service';
import { PushSubscriptionValidationError } from '@/lib/push/subscription';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    enforceSameOrigin(request);
    const body = await readJsonObject(request);
    const userId = await requireRouteUserId();
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
    if (!hasPersistenceConfiguration()) {
      return NextResponse.json(
        { error: 'persistence-not-configured' },
        { status: 503 }
      );
    }

    const registered = await registerPushSubscription(
      getPersistenceStore(),
      userId,
      body
    );
    return NextResponse.json(
      { ok: true, id: registered.id },
      { status: 201, headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    if (error instanceof PushHttpError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    if (error instanceof PushSubscriptionValidationError) {
      return NextResponse.json({ error: error.code }, { status: 400 });
    }
    if (
      error instanceof PersistenceValidationError &&
      error.code === 'identity-mismatch'
    ) {
      return NextResponse.json({ error: 'endpoint-owned-by-another-user' }, { status: 409 });
    }
    return NextResponse.json({ error: 'subscription-save-failed' }, { status: 500 });
  }
}
