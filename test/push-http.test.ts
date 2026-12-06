import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PushHttpError,
  enforceSameOrigin,
  readJsonObject,
} from '../lib/push/http';

function request(
  body: string,
  headers: Record<string, string> = {},
  url = 'https://terminal.example/api/push/subscribe'
): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

test('P7-HTTP 1 - same-origin requests pass and cross-origin requests fail', () => {
  enforceSameOrigin(
    request('{}', { origin: 'https://terminal.example' })
  );

  assert.throws(
    () => enforceSameOrigin(request('{}', { origin: 'https://attacker.example' })),
    (error: unknown) =>
      error instanceof PushHttpError &&
      error.status === 403 &&
      error.code === 'origin-not-allowed'
  );
});

test('P7-HTTP 2 - JSON object bodies are required', async () => {
  const parsed = await readJsonObject(request('{"endpoint":"x"}'));
  assert.deepEqual(parsed, { endpoint: 'x' });

  await assert.rejects(() => readJsonObject(request('not json')), PushHttpError);
  await assert.rejects(() => readJsonObject(request('[]')), PushHttpError);
  await assert.rejects(
    () =>
      readJsonObject(
        new Request('https://terminal.example/api/push/subscribe', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: '{}',
        })
      ),
    (error: unknown) => error instanceof PushHttpError && error.status === 415
  );
});

test('P7-HTTP 3 - oversized bodies are rejected before parsing', async () => {
  const body = JSON.stringify({ endpoint: 'x'.repeat(9 * 1024) });
  await assert.rejects(
    () => readJsonObject(request(body)),
    (error: unknown) => error instanceof PushHttpError && error.status === 413
  );
});
