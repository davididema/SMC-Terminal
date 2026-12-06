import { NextResponse } from 'next/server';

import { getPersistenceStore, hasPersistenceConfiguration } from '@/lib/persistence/server';
import {
  PushHttpError,
  enforceSameOrigin,
  readJsonObject,
} from '@/lib/push/http';
import { requireRouteUserId } from '@/lib/push/route-auth';
import { removePushSubscription } from '@/lib/push/service';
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

    const removed = await removePushSubscription(
      getPersistenceStore(),
      userId,
      body.endpoint
    );
    return NextResponse.json(
      { ok: true, removed },
      { headers: { 'cache-control': 'no-store' } }
    );
  } catch (error) {
    if (error instanceof PushHttpError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    if (error instanceof PushSubscriptionValidationError) {
      return NextResponse.json({ error: error.code }, { status: 400 });
    }
    return NextResponse.json({ error: 'subscription-remove-failed' }, { status: 500 });
  }
}
