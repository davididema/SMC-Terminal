import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

interface ShownNotification {
  title: string;
  options: {
    body: string;
    tag: string;
    data: Record<string, unknown>;
  };
}

interface Harness {
  shown: ShownNotification[];
  focus: number;
  navigate: string[];
  opened: string[];
  fetchCalls: Array<{ url: string; body: Record<string, unknown> }>;
  push: (payload: unknown) => Promise<void>;
  click: (notification: unknown) => Promise<void>;
  subscriptionChange: (input: {
    oldSubscription?: unknown;
    newSubscription?: unknown;
  }) => Promise<void>;
}

function harness(options: { noWindows?: boolean } = {}): Harness {
  const shown: ShownNotification[] = [];
  const focus = { count: 0 };
  const navigate: string[] = [];
  const opened: string[] = [];
  const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const listeners = new Map<string, (event: unknown) => void>();

  const client = {
    url: 'https://terminal.example/dashboard',
    focus: async () => {
      focus.count += 1;
    },
    navigate: async (url: string) => {
      navigate.push(url);
    },
  };

  const self = {
    location: { origin: 'https://terminal.example' },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, listener);
    },
    skipWaiting: () => {},
    registration: {
      showNotification: async (title: string, opts: ShownNotification['options']) => {
        shown.push({ title, options: opts });
      },
    },
    clients: {
      claim: async () => {},
      matchAll: async () => (options.noWindows ? [] : [client]),
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };

  const context = {
    self,
    URL,
    JSON,
    fetch: async (url: string, init: { body: string }) => {
      fetchCalls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      return { ok: true };
    },
  };

  const source = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');
  vm.runInNewContext(source, context, { filename: 'public/sw.js' });

  const run = async (type: string, event: Record<string, unknown>): Promise<void> => {
    let pending: Promise<unknown> | undefined;
    const listener = listeners.get(type);
    assert.ok(listener, `missing ${type} listener`);
    listener({ ...event, waitUntil: (promise: Promise<unknown>) => (pending = promise) });
    await pending;
  };

  return {
    shown,
    get focus() {
      return focus.count;
    },
    navigate,
    opened,
    fetchCalls,
    push: (payload) =>
      run('push', {
        data: payload === null ? null : { json: () => payload },
      }),
    click: (notification) => run('notificationclick', { notification }),
    subscriptionChange: (input) => run('pushsubscriptionchange', input),
  };
}

const genuine = {
  type: 'smc-signal',
  version: 1,
  signalId: 'EURUSD:1m:trigger-1:zone-1',
  symbolId: 'EURUSD',
  timeframe: '1m',
  direction: 'LONG',
  title: 'EURUSD LONG signal',
  body: 'BOS confirmed',
  url: '/dashboard?symbol=EURUSD&timeframe=1m',
  tag: 'EURUSD:1m:trigger-1:zone-1',
};

test('P7-SW 1 - a genuine signal displays a notification with a same-origin path', async () => {
  const app = harness();
  await app.push(genuine);

  assert.equal(app.shown.length, 1);
  assert.equal(app.shown[0].title, 'EURUSD LONG signal');
  assert.equal(app.shown[0].options.body, 'BOS confirmed');
  assert.equal(app.shown[0].options.tag, genuine.signalId);
  assert.equal(app.shown[0].options.data.url, '/dashboard?symbol=EURUSD&timeframe=1m');
});

test('P7-SW 2 - non-signal, test, and malformed payloads show nothing', async () => {
  for (const payload of [
    null,
    { ...genuine, type: 'other' },
    { ...genuine, direction: 'NO_TRADE' },
    { ...genuine, signalId: '' },
    { ...genuine, isTest: true, direction: 'NO_TRADE' },
    { ...genuine, title: '' },
    { ...genuine, body: '' },
    [],
  ]) {
    const app = harness();
    await app.push(payload);
    assert.equal(app.shown.length, 0);
  }
});

test('P7-SW 3 - absolute and protocol-relative URLs fall back to the dashboard', async () => {
  for (const url of ['https://attacker.example/steal', '//attacker.example/steal', 'javascript:alert(1)']) {
    const app = harness();
    await app.push({ ...genuine, url });
    assert.equal(app.shown[0].options.data.url, '/dashboard');
  }
});

test('P7-SW 4 - notification click focuses and navigates an existing same-origin client', async () => {
  const app = harness();
  await app.click({
    close: () => {},
    data: { url: '/dashboard?symbol=EURUSD&timeframe=1m' },
  });

  assert.equal(app.focus, 1);
  assert.deepEqual(app.navigate, ['/dashboard?symbol=EURUSD&timeframe=1m']);
});

test('P7-SW 5 - notification click opens a window when no client is available', async () => {
  const app = harness({ noWindows: true });
  await app.click({
    close: () => {},
    data: { url: '/dashboard' },
  });
  assert.deepEqual(app.opened, ['/dashboard']);
});

test('P7-SW 6 - subscription rotation syncs unsubscribe and subscribe best-effort', async () => {
  const app = harness();
  await app.subscriptionChange({
    oldSubscription: { endpoint: 'https://fcm.googleapis.com/old' },
    newSubscription: {
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/new',
        expirationTime: null,
        keys: { p256dh: 'p', auth: 'a' },
      }),
    },
  });

  assert.equal(app.fetchCalls.length, 2);
  assert.equal(app.fetchCalls[0].url, '/api/push/unsubscribe');
  assert.equal(app.fetchCalls[1].url, '/api/push/subscribe');
  assert.equal(app.fetchCalls[1].body.endpoint, 'https://fcm.googleapis.com/new');
});
