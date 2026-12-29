import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { setup } from './helpers.ts';
import { internal } from '../packages/kernel/registry.ts';
import { cliRequest } from '../apps/server/cli-rpc.ts';
test('large mail fetches body and explicit sections separately; a batch keeps distinct same-named PDFs', async (t) => {
  const app = await setup(t);
  await app.plugins.enable('mail');
  app.store.put('mail-accounts', 'fixture', {
    id: 'fixture',
    name: 'Fixture',
    user: 'test',
    mailbox: 'INBOX',
  });
  const rows = [21, 22, 23].map((uid) => ({
    id: 'id' + uid,
    accountId: 'fixture',
    mailbox: 'INBOX',
    uid,
    validity: '8',
    size: 12_000_000,
    seenAt: new Date().toISOString(),
  }));
  for (const r of rows) app.store.put('mail', r.id, r);
  const fetched: string[] = [];
  const pdf = Buffer.concat([Buffer.from('%PDF-synthetic'), Buffer.alloc(5_100_000, 17)]);
  let epoch = '8';
  const imap = {
    get mailbox() {
      return { uidValidity: epoch };
    },
    getMailboxLock: async () => ({ release() {} }),
    fetchOne: async (uid: number, options: any) => {
      assert(options.bodyStructure && !options.source);
      return {
        uid,
        bodyStructure: {
          type: 'multipart/mixed',
          childNodes: [
            { type: 'text/plain', part: '1', size: 4 },
            {
              type: 'application/pdf',
              part: '2',
              disposition: 'attachment',
              dispositionParameters: { filename: '../invoice.pdf' },
            },
            {
              type: 'text/plain',
              part: '3',
              disposition: 'attachment',
              parameters: { name: 'memo.txt' },
            },
          ],
        },
      };
    },
    download: async (uid: number, part: string, options: any) => {
      assert(options.uid);
      fetched.push(uid + ':' + part);
      return {
        content: Readable.from([
          part === '2' ? (uid === 22 ? Buffer.from('%PDF-other') : pdf) : Buffer.from('text'),
        ]),
      };
    },
  };
  (app.mail as any).connect = async () => ({ client: imap, close: async () => {} });
  const call = (name: string, input: any) => app.registry.call('mail.' + name, input, internal);
  const list = await call('attachments', { id: 'id21' });
  assert.equal(list[0].part, '2');
  assert(!list[0].name.includes('/'));
  assert.equal(fetched.length, 0);
  const body = await call('read', { id: 'id21' });
  assert.equal(body.text, 'text');
  assert.deepEqual(fetched, ['21:1']);
  assert(JSON.stringify(body).length < 2048);
  const solo = await call('download', { id: 'id21', part: '2' });
  assert((await readFile(solo.path)).equals(pdf));
  const query = {
    name: 'mail download',
    input: { ids: rows.map((r) => r.id), pdfOnly: true },
    confirm: true,
    requestId: 'unique',
  };
  const client = { id: 'reader', name: 'Fixture', scopes: ['mail.read'] };
  await assert.rejects(cliRequest(app, 'operation', query, client), { code: 'cli_scope' });
  const exporter = { ...client, scopes: ['mail.attachments'] };
  const result: any = await cliRequest(app, 'operation', query, exporter);
  assert.equal(result.count, 2);
  assert.equal(result.duplicates, 1);
  const contents = unzipSync(await readFile(result.path));
  assert.deepEqual(Object.keys(contents), ['invoice.pdf', 'invoice (2).pdf']);
  assert(Buffer.from(contents['invoice.pdf']).equals(pdf));
  assert.equal(Buffer.from(contents['invoice (2).pdf']).toString(), '%PDF-other');
  const again: any = await cliRequest(app, 'operation', query, exporter);
  assert.equal(again.path, result.path);
  assert.deepEqual(fetched, ['21:1', '21:2', '21:2', '22:2', '23:2']);
  await assert.rejects(
    app.registry.call(
      'mail.download',
      { id: 'id21', part: '2' },
      { kind: 'agent', personaId: 'outsider', permissions: new Set(['mail.attachments']) },
    ),
    { code: 'mail_scope' },
  );
  await assert.rejects(call('download', { id: 'id21', part: '99' }), { code: 'mail_part_missing' });
  epoch = '9';
  await assert.rejects(call('download', { id: 'id22', part: '2' }), { code: 'mail_epoch' });
  assert.equal((await readdir(join(app.runtime, 'exports', 'mail-files'))).length, 2);
});
