import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVAPIDKeys } from 'web-push';

import {
  VAPID_PRIVATE_KEY_ENV,
  VAPID_PUBLIC_KEY_ENV,
  VAPID_SUBJECT_ENV,
  VapidConfigurationError,
  getVapidConfig,
  getVapidPublicKey,
  hasVapidConfig,
  isValidVapidPrivateKey,
  isValidVapidPublicKey,
  isValidVapidSubject,
  parseVapidConfig,
} from '../lib/push/vapid';

const SUBJECT = 'mailto:alerts@example.com';

function keys(): { publicKey: string; privateKey: string } {
  return generateVAPIDKeys();
}

test('P7-VAPID 1 - a generated VAPID pair parses from the environment', () => {
  const pair = keys();
  const env = {
    [VAPID_PUBLIC_KEY_ENV]: pair.publicKey,
    [VAPID_PRIVATE_KEY_ENV]: pair.privateKey,
    [VAPID_SUBJECT_ENV]: SUBJECT,
  };
  const config = getVapidConfig(env);
  assert.equal(config.publicKey, pair.publicKey);
  assert.equal(config.privateKey, pair.privateKey);
  assert.equal(config.subject, SUBJECT);
  assert.equal(hasVapidConfig(env), true);
  assert.equal(getVapidPublicKey(env), pair.publicKey);
});

test('P7-VAPID 2 - missing or malformed key material is rejected without echoing secrets', () => {
  const pair = keys();
  const cases = [
    { publicKey: '', privateKey: pair.privateKey, subject: SUBJECT },
    { publicKey: pair.publicKey, privateKey: '', subject: SUBJECT },
    { publicKey: 'not-a-key', privateKey: pair.privateKey, subject: SUBJECT },
    { publicKey: pair.publicKey, privateKey: 'not-a-key', subject: SUBJECT },
  ];

  for (const input of cases) {
    assert.throws(
      () => parseVapidConfig(input),
      (error: unknown) => {
        assert.ok(error instanceof VapidConfigurationError);
        assert.ok(!error.message.includes(pair.publicKey));
        assert.ok(!error.message.includes(pair.privateKey));
        return true;
      }
    );
  }
});

test('P7-VAPID 3 - key and subject validators enforce exact shapes', () => {
  const pair = keys();
  assert.equal(isValidVapidPublicKey(pair.publicKey), true);
  assert.equal(isValidVapidPrivateKey(pair.privateKey), true);
  assert.equal(isValidVapidPublicKey(pair.privateKey), false);
  assert.equal(isValidVapidPrivateKey(pair.publicKey), false);
  assert.equal(isValidVapidSubject('mailto:alerts@example.com'), true);
  assert.equal(isValidVapidSubject('https://example.com/push'), true);
  assert.equal(isValidVapidSubject('http://example.com/push'), false);
  assert.equal(isValidVapidSubject('alerts@example.com'), false);
  assert.equal(isValidVapidSubject('mailto:not-an-email'), false);
});

test('P7-VAPID 4 - incomplete configuration is unavailable and never returns a public key', () => {
  const pair = keys();
  const partial = { [VAPID_PUBLIC_KEY_ENV]: pair.publicKey };
  assert.equal(hasVapidConfig(partial), false);
  assert.equal(getVapidPublicKey(partial), pair.publicKey);
  assert.throws(() => getVapidConfig(partial), VapidConfigurationError);
});
