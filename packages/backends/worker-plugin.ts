import type { Backend } from '../contracts/index.ts';
import { defineManifest, type Plugin } from '../kernel/registry.ts';
import type { Router } from '../kernel/router.ts';
import { registerInferenceAdapters } from './catalog.ts';

/** Owns the host process, adapter registration and all in-flight host calls. */
export function workerPlugin(manifest: unknown, router: Router, create: () => Backend, protocol = 'native'): Plugin {
  return { manifest: defineManifest(manifest), activate(ctx) {
    const backend = create();
    const generate = backend.generate.bind(backend);
    backend.generate = (request) => generate({ ...request,
      signal: AbortSignal.any([request.signal, ctx.signal]) });
    const unregister = router.executors.register({
      id: backend.kind, owner: manifestId(), label: defineManifest(manifest).name, protocol,
    }, backend);
    ctx.dispose(async () => {
      try { await unregister(); }
      finally { await backend.close?.(); }
    });
    registerInferenceAdapters(ctx.capabilities, router.backends, [backend.kind], manifestId());
  } };
  function manifestId() { return defineManifest(manifest).id; }
}
