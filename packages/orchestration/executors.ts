import { invariant, type Backend, type GenerateRequest, type GenerateResult, type Profile } from '../contracts/index.ts';
import type { SessionCapabilities } from '../contracts/execution.ts';

/** Providers have no conversation authority. Only the session side accepts a principal. */
export type InferenceTransport = {
  generate(request: Pick<GenerateRequest, 'requestId' | 'messages' | 'profile' | 'reasoning' | 'signal'> & { toolPolicy: 'none' }): Promise<GenerateResult>;
};
export type WorkExecutor = Pick<Backend, 'kind' | 'capabilities' | 'generate' | 'steer' | 'createSession' | 'archiveSession' | 'inspect' | 'close'>;
export type HostInfo = { id: string; label: string; owner: string; protocol: string };
export type ExecutorStatus = HostInfo & { registered: boolean; readiness: 'unverified' | 'embedded'; capabilities?: SessionCapabilities };

/** Runtime registrations belong to plugin lifetimes, never to persisted model settings. */
export class Executors {
  private hosts = new Map<string, { info: HostInfo; backend: Backend }>();
  private sessions = new WeakMap<Backend, Backend>();
  private transports = new WeakMap<Backend, Backend>();
  constructor(private readonly bindings: Map<string, Backend>) {}
  bind(provider: Backend, runtime: Backend) {
    this.sessions.set(provider, runtime);
    this.transports.set(runtime, provider);
  }
  register(info: HostInfo, backend: Backend) {
    invariant(!this.hosts.has(backend.kind) && !this.bindings.has(backend.kind) && info.id === backend.kind,
      'executor_conflict', '工作端已注册或标识不匹配。');
    this.hosts.set(info.id, { info, backend });
    this.bindings.set(info.id, backend);
    return () => {
      if (this.hosts.get(info.id)?.backend !== backend) return;
      const bound=this.bindings.get(info.id);
      this.hosts.delete(info.id);
      this.bindings.delete(info.id);
      // A wrapped transport may own its own session pool.
      if (bound && bound !== backend) return bound.close?.();
    };
  }
  session(provider: Backend): Backend {
    return this.sessions.get(provider) ?? provider;
  }
  inference(provider: Backend): InferenceTransport {
    const transport = this.transports.get(provider) ?? provider;
    invariant(!this.hosts.has(transport.kind), 'worker_only', '工作端不能用于无工具的模型调用。');
    return transport;
  }
  describe(profile: Profile, backend: Backend): ExecutorStatus {
    const runtime = this.session(backend);
    const host = this.hosts.get(runtime.kind);
    return {
      ...(host?.info ?? { id: runtime.kind, owner: 'core', label: runtime.kind === 'pi' ? 'Pi' : runtime.kind, protocol: 'embedded' }),
      readiness:host?'unverified':'embedded',
      registered: host ? this.bindings.get(runtime.kind) === host.backend : true,
      capabilities: runtime.capabilities?.(profile),
    };
  }
  list() { return [...this.hosts.values()].map(({ info }) => ({...info})); }
}
