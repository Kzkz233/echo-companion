import type { Backend } from '../contracts/index.ts';
import { defineManifest, type Plugin } from '../kernel/registry.ts';
import type { Router } from '../kernel/router.ts';
import { registerInferenceAdapters, type WorkerCatalog } from './catalog.ts';
import type { WorkerLaunches, LaunchResolver, InstalledWorker } from '../kernel/worker-launches.ts';

/** Owns the host process, adapter registration and all in-flight host calls. */
export function workerPlugin(
  manifest: unknown,
  router: Router,
  launches: WorkerLaunches,
  create: () => Backend,
  options: { protocol?: string; installed?:InstalledWorker; resolve?: LaunchResolver; catalog?: WorkerCatalog } = {},
): Plugin {
  const definition = defineManifest(manifest);
  return {
    manifest: definition,
    activate(ctx) {
      const backend = create();
      const generate = backend.generate.bind(backend);
      ctx.dispose(launches.attach(backend.kind, options.resolve,options.installed));
      backend.generate = async (request) => {
        const scoped = { ...request, signal: AbortSignal.any([request.signal, ctx.signal]) };
        await launches.authorize(scoped);
        scoped.signal.throwIfAborted();
        return generate(scoped);
      };
      const unregister = router.executors.register(
        {
          id: backend.kind,
          owner: definition.id,
          label: definition.name,
          protocol: options.protocol ?? 'acp-stdio',
        },
        backend,
      );
      ctx.dispose(async () => {
        try {
          await unregister();
        } finally {
          await backend.close?.();
        }
      });
      registerInferenceAdapters(
        ctx.capabilities,
        router.backends,
        [backend.kind],
        definition,
        options.catalog,
      );
    },
  };
}
