import packageManifest from './echo-plugin.json' with { type: 'json' };
import { defineManifest } from '../../packages/kernel/registry.ts';
import { mkdir, readdir, readFile, lstat, rm, rename, realpath } from 'node:fs/promises';
import { restoredIdentity, stageRestoredCopy, storageMigrationStatus } from '../../packages/kernel/storage.ts';
import { resolve, join, relative, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { invariant, SafeTaskFailure } from '../../packages/contracts/index.ts';
import { Store } from '../../packages/kernel/store.ts';
import { workerTask } from '../../packages/kernel/worker-task.ts';
import type { Plugin } from '../../packages/kernel/registry.ts';
import { operations } from '../shared.ts';
const config = z.object({
  directory: z.string().default(''),
  packed: z.boolean().default(false),
  keep: z.number().int().min(1).max(365).default(7),
});
const name = /^echo-backup-[\dT.-]+Z-[\w-]+$/;
export class Backups {
  private busy = false;
  constructor(
    readonly store: Store,
    readonly root: string,
    readonly portableOwners: () => import('./portable-assets.ts').OwnerPaths[] = () => [],
  ) {}
  config() {
    return config.parse(this.store.get('backup.config', {}));
  }
  async run(signal: AbortSignal) {
    invariant(!this.busy, 'backup_busy', '备份正在进行');
    const c = this.config();
    invariant(c.directory, 'backup_directory', '请先选择备份目录');
    this.busy = true;
    try {
      await mkdir(c.directory, { recursive: true });
      const base = await realpath(c.directory),
        id = 'echo-backup-' + new Date().toISOString().replace(/:/g, '.') + '-' + randomUUID(),
        temp = join(base, '.incomplete-' + id),
        destination = join(base, id);
      const result = await workerTask<any>(
        this.root,
        'backup-worker',
        'plugins/backup/backup-worker.ts',
        {
          database: this.store.path,
          destination: temp,
          packed: c.packed,
          owners: this.portableOwners(),
        },
        signal,
        3600000,
      );
      await this.inspect(temp, signal);
      signal.throwIfAborted();
      await rename(temp, destination);
      const completed = { ...result, directory: destination, at: new Date().toISOString() };
      this.store.set('backup.last', completed);
      this.store.set('backup.failure', '');
      const entries = (await readdir(base))
        .filter((p) => name.test(p))
        .sort()
        .reverse();
      for (const old of entries.slice(c.keep)) {
        const path = resolve(base, old);
        invariant(relative(base, path) === old, 'backup_path', '清理目标不在备份目录内');
        const info = await lstat(path);
        if (info.isDirectory() && !info.isSymbolicLink()) {
          const m = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
          if (['echo-backup-v1', 'echo-backup-v2'].includes(m.format))
            await rm(path, { recursive: true });
        }
      }
      return completed;
    } catch (error) {
      // A new backup publishes a distinct snapshot. Another scheduled slot can
      // never repeat an external write or overwrite a previous snapshot.
      const detail = error instanceof Error ? error.message : '备份未完成';
      const failure = new SafeTaskFailure(
        'backup_failed',
        /ENOSPC/i.test(detail)
          ? '备份空间不足，请释放空间或更换备份目录。下次仍将按计划执行。'
          : detail,
      );
      this.store.set('backup.failure', failure.message);
      throw failure;
    } finally {
      this.busy = false;
    }
  }
  async inspect(directory: string, signal: AbortSignal = new AbortController().signal) {
    return workerTask<any>(
      this.root,
      'restore-worker',
      'plugins/backup/restore-worker.ts',
      { directory },
      signal,
      3600000,
    );
  }
  async restore(directory: string, target: string, signal: AbortSignal, migrate = false) {
    return workerTask<any>(
      this.root,
      'restore-worker',
      'plugins/backup/restore-worker.ts',
      { directory, target, migrate },
      signal,
      3600000,
    );
  }
  plugin(): Plugin {
    return {
      config: { schema: config },
      manifest: defineManifest(packageManifest),
      activate: (ctx) => {
        const op = operations(ctx, 'backup');
        const dataRoot=dirname(this.store.path);
        let verified:Awaited<ReturnType<typeof restoredIdentity>>|undefined;
        op('useRestored','登记下次启动打开已验证的副本',z.object({destination:z.string(),confirmed:z.literal(true)}),
          'backup.write',async(v,_s,caller)=>{
            invariant(caller.kind==='ui'&&verified&&verified.destination===v.destination,'restore_target','请先在本机恢复并确认副本。');
            return stageRestoredCopy(dataRoot,verified);
          },false);
        op('status', '备份状态', z.object({}), 'backup.read', async () => ({
          dataRoot, migration:await storageMigrationStatus(dataRoot), verified:verified?.destination,
          busy: this.busy,
          last: this.store.get('backup.last', null),
          failure: this.store.get('backup.failure', ''),
        }));
        op('run', '生成完整备份', z.object({}), 'backup.write', (_v, s) => this.run(s), false);
        op(
          'inspect',
          '校验完整备份',
          z.object({ directory: z.string() }),
          'backup.read',
          (v, s) => this.inspect(v.directory, s),
          false,
        );
        op(
          'restore',
          '恢复到新的空数据目录；自动功能保持关闭',
          z.object({
            directory: z.string(),
            target: z.string(),
            confirmed: z.literal(true),
            migrate: z.boolean().default(false),
          }),
          'backup.write',
          async (v, s,caller) => {
            const result=await this.restore(v.directory, v.target, s, v.migrate);
            if(caller.kind==='ui') verified=await restoredIdentity(result.directory);
            return result;
          },
          false,
        );
        ctx.capabilities.provide('scheduler.independent-slots@1','backup.run','Echo 完整备份',()=>true);
        ctx.capabilities.provide('scheduler.handlers@1', 'backup.run', 'Echo 完整备份', (_v, s) =>
          this.run(s),
        );
      },
    };
  }
}
