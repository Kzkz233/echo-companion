import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup, temporary } from './helpers.ts';
import { packPlugin } from '../packages/kernel/plugin-package.ts';
import { internal } from '../packages/kernel/registry.ts';

test('portable restore keeps configured schedules and validated packages at their new location', async (t) => {
  const app = await setup(t),
    dir = await temporary(t),
    src = join(dir, 'fixture');
  await mkdir(src);
  await writeFile(
    join(src, 'echo-plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'fixture-portable',
      name: 'Test',
      description: 'Fixture',
      version: '1.0.0',
      permissions: [],
      dependencies: [],
    }),
  );
  await writeFile(join(src, 'main.mjs'), 'export default {}');
  const archive = join(dir, 'fixture.echo-plugin');
  await writeFile(join(src, 'LICENSE'), 'Synthetic test fixture');
  await packPlugin(src, archive, 'main.mjs', ['main.mjs', 'LICENSE'], 'module');
  const { sha256 } = await app.extensions.inspectPackage(archive);
  await app.extensions.installPackage(archive, sha256);
  app.store.set('plugins.intent', {
    ...app.store.get('plugins.intent', {}),
    'fixture-portable': true,
  });
  app.store.set('review.tasks', [{ id: 'example', enabled: true }]);
  const art = join(app.runtime, 'avatar-assets', 'example');
  await mkdir(art, { recursive: true });
  await writeFile(join(art, 'frame.png'), 'synthetic');
  app.store.put('avatar-assets', 'example', { directory: art });
  app.store.set('backup.config', { directory: join(dir, 'backups'), keep: 1 });
  const signal = new AbortController().signal,
    b = await app.backups.run(signal);
  const m = await app.backups.inspect(b.directory);
  assert.equal(m.packages.length, 1);
  const dest = join(dir, 'migrated');
  await app.backups.restore(b.directory, dest, signal, true);
  const db = new DatabaseSync(join(dest, 'echo.sqlite'), { readOnly: true });
  try {
    const rec = JSON.parse(
      (
        db
          .prepare(
            "select data from documents where namespace='module-extensions' and id='fixture-portable'",
          )
          .get() as any
      ).data,
    );
    assert.equal(await readFile(join(rec.directory, 'main.mjs'), 'utf8'), 'export default {}');
    assert.ok(rec.directory.startsWith(dest));
    const asset = JSON.parse(
      (
        db
          .prepare("SELECT data FROM documents WHERE namespace='avatar-assets' AND id='example'")
          .get() as any
      ).data,
    );
    assert.equal(asset.directory, join(dest, 'avatar-assets', 'example'));
    assert.equal(await readFile(join(asset.directory, 'frame.png'), 'utf8'), 'synthetic');
    const value = (k: string) =>
      JSON.parse((db.prepare('select value from kv where key=?').get(k) as any).value);
    assert.equal(value('review.tasks')[0].enabled, true);
    assert.equal(value('plugins.intent')['fixture-portable'], false);
  } finally {
    db.close();
  }
  await writeFile(join(b.directory, m.packages[0].directory, 'main.mjs'), 'modified');
  await assert.rejects(app.backups.inspect(b.directory), /校验/);
});

test('Zotero uses the scope bound to the local server and separates writes from reads', async (t) => {
  const app = await setup(t);
  await app.plugins.enable('zotero');
  app.store.set('zotero.config', { serverId: 'local-server', secretRef: 'test-zotero' });
  t.mock.method(app.secrets, 'get', async () => 'local-fixture');
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: any, init: any) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'http://127.0.0.1:23119');
    assert.equal(init.headers['Zotero-Server-ID'], 'local-server');
    calls.push(url.pathname);
    const data = url.pathname.endsWith('/collections')
      ? { name: 'Examples', parentCollection: false }
      : { title: 'Example', collections: ['23456789'] };
    return Response.json([{ key: '23456789', version: 2, data }]);
  });
  assert.deepEqual(await app.registry.call('zotero.refresh', {}, internal), {
    items: 1,
    collections: 1,
  });
  const caller = { kind: 'agent' as const, permissions: new Set(['zotero.read']) };
  const rows = (await app.registry.call('zotero.search', { query: 'example' }, caller)) as any[];
  assert.equal(rows[0].title, 'Example');
  assert.equal(rows[0].uri, 'zotero://select/library/items/23456789');
  await assert.rejects(
    app.registry.call(
      'zotero.setCollections',
      { key: '23456789', version: 2, collections: [] },
      caller,
    ),
  );
  assert.equal(calls.length, 3);
});
test('retired desktop drivers are not registered in new installs',async t=>{const app=await setup(t,[]);for(const id of ['browser-use','computer-use'])assert(!app.plugins.plugins.has(id));});
