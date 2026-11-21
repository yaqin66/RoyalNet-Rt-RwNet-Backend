import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { redact, redactMessage } from '../../src/core/logger.js';

describe('logger redaction', () => {
  it('menyensor key sensitif pada level atas', () => {
    const out = redact({
      msg: 'x',
      password: 'p@ssw0rd',
      apiKey: 'abc',
      authorization: 'Bearer xyz',
      nested: { token: 'tok', safe: 'ok' },
    }) as Record<string, unknown>;

    assert.equal(out['password'], '[REDACTED]');
    assert.equal(out['apiKey'], '[REDACTED]');
    assert.equal(out['authorization'], '[REDACTED]');
    assert.deepEqual(out['nested'], { token: '[REDACTED]', safe: 'ok' });
  });

  it('menyensor pada array', () => {
    const out = redact([{ secret: 'a' }, { normal: 'b' }]) as Array<Record<string, unknown>>;
    assert.equal(out[0]?.['secret'], '[REDACTED]');
    assert.equal(out[1]?.['normal'], 'b');
  });

  it('menyensor kredensial di dalam pesan error (URL)', () => {
    assert.equal(
      redactMessage('connect failed: postgres://user:pw@127.0.0.1:5432/db'),
      'connect failed: postgres://user:****@127.0.0.1:5432/db',
    );
  });

  it('mengubah Error menjadi objek yang aman', () => {
    const out = redact(new Error('bad postgres://u:p@h/d')) as Record<string, unknown>;
    assert.equal(out['name'], 'Error');
    assert.equal(out['message'], 'bad postgres://u:****@h/d');
  });

  it('tidak melempar pada struktur dalam (siklik terbatas)', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    assert.doesNotThrow(() => redact(cyclic));
  });
});
