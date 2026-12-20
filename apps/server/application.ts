import { installClientManagement } from './query-clients.ts';
import { installCoordinator } from '../../packages/orchestration/coordinator.ts';
import { Maintenance, contributeMaintenance } from '../../packages/kernel/maintenance.ts';
import { occurrenceHistory } from '../../packages/kernel/schedule-policy.ts';
import { latestFailedTaskExecutions, recordedTasks, taskExecutionFailures, taskHistory } from '../../packages/kernel/task-history.ts';
import { Deliveries, defaultOutputTargets } from '../../packages/kernel/delivery.ts';
import { modelFieldsForTask, configuredTaskModel } from '../../packages/contracts/task-model.ts';
import { characterSettings } from '../../packages/kernel/characters.ts';
import { characterActive, characterEnabled } from '../../packages/kernel/characters.ts';
import { ensureBundledEmbedding } from './bundled-models.ts';
import { registerChatSetup } from './chat-setup.ts';
import { registerStarterCharacters } from './starter-characters.ts';
import {
  clockComponent,
  storageComponent,
  modelServicesComponent,
} from '../../packages/kernel/core-components.ts';
import { configuredTimezone } from '../../packages/kernel/time.ts';
import { MailTriggers } from '../../plugins/mail-triggers/index.ts';
import { chatStickPlugin } from '../../plugins/chatstick/index.ts';
import { defineCharacterFeatures, managedConversation } from '../../packages/kernel/characters.ts';
import { Delegations } from '../../plugins/delegation/index.ts';
import { Groups } from '../../plugins/groups/index.ts';
import { avatarPlugin } from '../../plugins/avatar/index.ts';
import { Channels } from '../../plugins/channels/index.ts';
import { defineReplyImages } from '../../packages/kernel/reply-images.ts';
import { QQ } from '../../plugins/qq/index.ts';
import { version } from '../../packages/contracts/version.ts';
import { Updates } from '../../packages/kernel/updates.ts';
import { attachmentInput } from '../../packages/contracts/execution.ts';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { conversationPermissions, hostAnswerSchema } from '../../packages/contracts/interaction.ts';
import { echoToolPermissions, migrateRoleToolGrants, type HarnessMcpProvider } from '../../packages/kernel/tool-access.ts';
import { projectRoot } from '../../packages/backends/project-root.ts';
import {
  id,
  conversationSchema,
  profileSchema,
  preferencesSchema,
  EchoError,
  reasoning,
  invariant,
  type Conversation,
  type Backend,
} from '../../packages/contracts/index.ts';
import { Store } from '../../packages/kernel/store.ts';
import { Events } from '../../packages/kernel/events.ts';
import { Registry, PluginManager, internal } from '../../packages/kernel/registry.ts';
import { Extensions } from '../../packages/kernel/extensions.ts';
import { ExternalMcp } from '../../packages/kernel/external-mcp.ts';
import { FrontendCatalog } from '../../packages/kernel/frontend.ts';
import { Router } from '../../packages/kernel/router.ts';
import { Secrets } from '../../packages/kernel/secrets.ts';
import { MaterialSources } from '../../packages/kernel/materials.ts';
import { defaultNetworkSettings, networkSettings, type NetworkSettings } from '../../packages/contracts/network-settings.ts';
import { createModelNetwork } from '../../packages/backends/model-network.ts';
import { configureNetwork } from '../../packages/kernel/network.ts';
import { Retrieval } from '../../packages/kernel/retrieval.ts';
import { Automation, defineAutomation, mergeTaskSettings } from '../../packages/kernel/automation.ts';
import { TriggerActions, triggerAction } from '../../packages/kernel/trigger-actions.ts';
import { Capabilities } from '../../packages/kernel/capabilities.ts';
import { Clock } from '../../packages/kernel/clock.ts';
import { Jobs } from '../../packages/kernel/jobs.ts';
import { Lifecycle } from '../../packages/kernel/lifecycle.ts';
import { CliCatalog } from '../../packages/kernel/cli-catalog.ts';
import { Badges, badgeRead } from '../../packages/kernel/badges.ts';
import { Files } from '../../plugins/files/index.ts';
import { Agenda } from '../../plugins/agenda/index.ts';
import { Scheduler } from '../../plugins/scheduler/index.ts';
import { Assets } from '../../plugins/assets/index.ts';
import { Care } from '../../plugins/care/index.ts';
import { Reflections } from '../../plugins/reflections/index.ts';
import { Documents } from '../../plugins/documents/index.ts';
import { SpeechRecognition } from '../../plugins/asr/index.ts';
import { Mailbox } from '../../plugins/mail/index.ts';
import { zoteroPlugin } from '../../plugins/zotero/index.ts';
import { browserPlugin } from '../../plugins/browser-use/index.ts';
import { computerPlugin } from '../../plugins/computer-use/index.ts';
import { Backups } from '../../plugins/backup/index.ts';
import { Notifications } from '../../plugins/notifications/index.ts';
import { Approvals } from '../../plugins/approvals/index.ts';
import { MailActions } from '../../plugins/mail-actions/index.ts';
import { SemanticSearch } from '../../plugins/semantic/index.ts';
import { ApiBackend } from '../../packages/backends/api.ts';
import { CodexBackend } from '../../packages/backends/codex.ts';
import { AcpBackend } from '../../packages/backends/acp.ts';
import acpWorkerManifest from '../../plugins/worker-acp/echo-plugin.json' with { type: 'json' };
import { DshBackend } from '../../packages/backends/dsh.ts';
import { workerPlugin } from '../../packages/backends/worker-plugin.ts';
import codexWorkerManifest from '../../plugins/worker-codex/echo-plugin.json' with { type: 'json' };
import dshWorkerManifest from '../../plugins/worker-dsh/echo-plugin.json' with { type: 'json' };
import { Knowledge } from '../../plugins/knowledge/index.ts';
import { Personas } from '../../plugins/persona/index.ts';
import { Memories } from '../../plugins/memory/index.ts';
import { Observations } from '../../plugins/observation/index.ts';
import { Reviews } from '../../plugins/review/index.ts';
import {
  modelProfileSchema,
  connectionSchema,
  inferenceTasks,
} from '../../packages/contracts/inference.ts';
import { installCoreInference } from '../../packages/backends/catalog.ts';
import { Embeddings } from '../../plugins/embeddings/index.ts';
import { LocalModelPool } from '../../packages/kernel/local-model-pool.ts';
import { LocalModels, localRuntimeConfig } from '../../plugins/local-models/index.ts';
import { effectiveReasoning } from '../../packages/backends/model-metadata.ts';
import { reasoningStyle } from '../../packages/contracts/reasoning.ts';

export class Application {
  readonly jobs: Jobs;
  readonly lifecycle: Lifecycle;
  readonly cli: CliCatalog;
  readonly badges: Badges;
  readonly store: Store;
  readonly events = new Events();
  readonly registry = new Registry();
  readonly coordinator:ReturnType<typeof installCoordinator>;
  readonly capabilities = new Capabilities();
  readonly clock = new Clock();
  readonly plugins = new PluginManager(this.registry, this.capabilities);
  readonly router: Router;
  readonly secrets: Secrets;
  readonly api: ApiBackend;
  readonly knowledge: Knowledge;
  readonly personas: Personas;
  readonly memories: Memories;
  readonly observations: Observations;
  readonly reviews: Reviews;
  readonly extensions: Extensions;
  readonly externalMcp: ExternalMcp;
  readonly frontend: FrontendCatalog;
  readonly materials = new MaterialSources(this.capabilities);
  readonly retrieval = new Retrieval(
    this.capabilities,
    () => this.store.get<any>('knowledge.config', {}).retrievalProvider,
  );
  readonly semantic: SemanticSearch;
  readonly embeddings: Embeddings;
  readonly localModels: LocalModels;
  readonly localResources: LocalModelPool;
  readonly files: Files;
  readonly agenda: Agenda;
  readonly scheduler: Scheduler;
  readonly automation: Automation;
  readonly triggerActions: TriggerActions;
  readonly deliveries: Deliveries;
  readonly assets: Assets;
  readonly care: Care;
  readonly mail: Mailbox;
  readonly mailTriggers: MailTriggers;
  readonly backups: Backups;
  readonly notifications: Notifications;
  readonly approvals: Approvals;
  readonly channels: Channels;
  readonly qq: QQ;
  readonly updates: Updates;
  readonly modelNetwork: ReturnType<typeof createModelNetwork>;
  private closing = false;
  private harnessMcp?: HarnessMcpProvider;
  private constructor(
    readonly runtime: string,
    readonly project: string,
    nativePath: string,
  ) {
    this.store = new Store(join(runtime, 'echo.sqlite'));
    this.updates = new Updates(project, runtime);
    this.router = new Router(this.store, this.events, this.capabilities);
    this.updates.register(this.registry, () => this.lifecycle.freeze(),
      () => this.lifecycle.restore(), () => { void this.lifecycle.resumeSaved(); });
    this.secrets = new Secrets(join(runtime, 'credentials'));
    this.modelNetwork = createModelNetwork(() => this.store.get<NetworkSettings>('network.models', defaultNetworkSettings));
    this.api = new ApiBackend((ref) => this.secrets.get(ref), this.modelNetwork.fetch);
    this.router.backends.set('api', this.api);
    let pi: Promise<import('../../packages/backends/pi.ts').PiBackend> | undefined;
    const getPi = () =>
      (pi ??= import('../../packages/backends/pi.ts').then(
        ({ PiBackend }) =>
          new PiBackend(
            this.registry,
            (ref) => this.secrets.get(ref),
            (principal) =>
              principal
                ? echoToolPermissions(
                    this.store,
                    false,
                    principal,
                    this.plugins.characterPermissions(),
                  )
                : new Set<string>(),
            this.runtime, this.modelNetwork.fetch,
          ),
      ));
    const piRuntime = {
      kind: 'pi',
      listModels: (profile) => this.api.listModels(profile),
      checkConnection: async (profile) => ({ ...(await this.api.checkConnection(profile)), kind: 'pi' }),
      capabilities: (profile) => ({
        contextManagement: 'echo',
        outputLimit: true,
        events: true,
        steer: true,
        images: profile.vision,
        projectTools: true,
      }),
      steer: async (request) => {
        invariant(pi, 'run_not_active', 'Pi 当前没有运行。');
        return (await pi).steer(request);
      },
      toolCatalog: async (request) => (await getPi()).toolCatalog(request),
      generate: async (request) => {
        return (await getPi()).generate(request);
      },
    } satisfies Backend;
    this.router.backends.set('pi', piRuntime);
    this.router.useConversationRuntime(this.api, piRuntime);
    const codexWorker = workerPlugin(
      codexWorkerManifest,
      this.router,
      () =>
        new CodexBackend(runtime, this.store, {
          list: (principal) => {
            const caller = {
              kind: 'mcp' as const,
              permissions: echoToolPermissions(
                this.store,
                false,
                principal,
                this.plugins.characterPermissions(),
              ),
              ...principal,
            };
            return this.registry.list(caller, true);
          },
          call: (principal, name, input, signal) => {
            const caller = {
              kind: 'mcp' as const,
              permissions: echoToolPermissions(
                this.store,
                false,
                principal,
                this.plugins.characterPermissions(),
              ),
              ...principal,
            };
            return this.registry.call(name, input, caller, signal);
          },
        }),
      'app-server',
    );
    const dshWorker = workerPlugin(dshWorkerManifest, this.router, () => {
      const backend = new DshBackend(runtime, this.store, (ref) => this.secrets.get(ref));
      backend.setEchoMcp(this.harnessMcp);
      return backend;
    }, 'dsh-sdk');
    installCoreInference(this.router.inference, this.router.backends, this.api);
    this.embeddings = new Embeddings(this.router);
    this.localResources = new LocalModelPool(()=>localRuntimeConfig.parse(this.store.get('models.config',this.store.get('local-models.config',{}))));
    this.localModels = new LocalModels(this.store, project, this.events,this.localResources);
    const core = this.capabilities.forOwner(
      { id: 'core', permissions: new Set(['*']), signal: new AbortController().signal },
      () => {},
    );
    this.automation = new Automation(core);
    this.jobs = new Jobs(core);
    const maintenance = new Maintenance(core);
    contributeMaintenance(core,'core.execution','会话与定时执行',{
      prepare:() => { this.router.pauseAdmission(); this.clock.pause(); },
      blockers:() => this.router.idle && !this.clock.active ? [] : ['后台执行尚未到达安全点'],
      seal:() => this.router.pauseForUpdate(),
      resume:() => { this.router.resumeAfterUpdateFailure(); this.clock.resume(); },
    });
    this.lifecycle = new Lifecycle({store:this.store,events:this.events,registry:this.registry,jobs:this.jobs,updates:this.updates}, maintenance);
    this.lifecycle.register();
    this.cli = new CliCatalog(core, this.registry);
    this.badges = new Badges(core, this.store);
    this.registry.register({ name: 'frontend.badges', owner: 'core', description: '读取页面未读标记', input: z.object({}), output: z.unknown(), permission: 'system.read', mcp: false, run: () => this.badges.snapshot() });
    this.registry.register({ name: 'frontend.read', owner: 'core', description: '确认已查看页面内容', input: badgeRead, output: z.unknown(), permission: 'system.write', mcp: false, run: v => this.badges.read(v.page, v.personaId, v.cursors) });
    core.provide('core.ui.badges@1', 'core.chat-badges', '聊天未读', () => {
      const rows = this.store.db.prepare(`SELECT json_extract(o.data,'$.personaId') personaId,MAX(r.rowid) sequence,
        MAX(COALESCE(json_extract(r.data,'$.updatedAt'),json_extract(r.data,'$.createdAt'))) at FROM documents r
        JOIN documents o ON o.namespace='outputs' AND o.id=json_extract(r.data,'$.outputId')
        WHERE r.namespace='output-deliveries' AND json_extract(r.data,'$.state')='delivered' AND json_extract(r.data,'$.targetId')='core.chat'
        GROUP BY json_extract(o.data,'$.personaId')`).all() as any[];
      return rows.map(row => ({ id: 'core.chat.' + row.personaId + '.' + row.sequence + '.' + row.at, page: 'character', personaId: row.personaId, at: row.at }));
    });
    core.provide('core.ui.badges@1', 'core.interaction-badges', '会话待处理请求', () => this.store.conversations().flatMap(c =>
      this.router.interactions.list(c.id).map(item => ({ id: 'core.interaction.' + item.id, page: c.kind === 'worker' ? 'automation' : 'character-session', personaId: c.personaId, at: new Date().toISOString(), pending: true }))));
    core.provide('core.ui.badges@1', 'core.work-badges', '子任务待查看', () => this.router.workSessions.list()
      .filter(w => ['failed', 'unknown'].includes(w.state)).map(w => ({ id: 'core.work.' + w.id, page: 'automation', personaId: w.personaId, at: w.updatedAt })));
    core.provide('core.jobs.sources@1', 'core.work-sessions', '子任务会话', input => {
      if (input.action === 'cancel') this.router.workSessions.cancel(input.id);
      return { jobs: this.router.workSessions.list().map(w => ({ id: w.id, state: w.state, title: w.title, personaId: w.personaId,
        conversationId: w.conversationId, parentId: w.parentConversationId, createdAt: w.createdAt, error: w.error,
        taskId: w.origin.id, taskType: w.origin.type, controls: ['running', 'waiting'].includes(w.state) ? ['cancel'] : [] })) };
    });
    core.provide('core.jobs.sources@1', 'core.conversations', '会话执行', input => {
      if (input.action === 'cancel') { const run = this.store.run(input.id); invariant(run?.state === 'running', 'job_state', '会话当前没有运行'); this.router.cancel(run.conversationId); }
      return { jobs:
      (this.store.db.prepare("SELECT id,json_extract(data,'$.state') state,json_extract(data,'$.conversationId') conversationId,json_extract(data,'$.createdAt') createdAt,json_extract(data,'$.error') error FROM runs ORDER BY rowid DESC LIMIT 100").all() as any[]).map(run => {
        return { id: run.id, requestId: run.id, state: run.state, conversationId: run.conversationId,
          createdAt: run.createdAt, ...(run.error ? { error: run.error } : {}), controls: run.state === 'running' ? ['cancel'] : [] };
      }) }; });
    this.deliveries = new Deliveries(this.store, this.router, this.events, core);
    contributeMaintenance(core,'core.output','渠道投递',{
      prepare:() => this.deliveries.pauseForUpdate(), blockers:() => this.deliveries.busy ? ['消息仍在投递'] : [],
      resume:() => this.deliveries.resumeAfterUpdateFailure(),
    });
    this.triggerActions = new TriggerActions(core, this.router, this.automation, this.deliveries);
    this.retrieval.define(core);
    defineAutomation(core);
    defineCharacterFeatures(core);
    defineReplyImages(core);
    this.files = new Files(this.store, join(runtime, 'Vault'), this.events);
    this.knowledge = new Knowledge(this.store, this.retrieval, this.files, project, this.events);
    this.agenda = new Agenda(this.store, this.events, this.materials, this.clock, this.deliveries);
    this.scheduler = new Scheduler(this.store, this.events, this.clock);
    this.assets = new Assets(this.store, this.files, this.events);
    this.care = new Care(this.store, this.router, this.events, this.clock, this.triggerActions);
    this.mail = new Mailbox(this.store, this.secrets, this.materials, this.events);
    this.backups = new Backups(this.store, project,()=>[...this.plugins.plugins.values()].map(({manifest})=>({owner:manifest.id,paths:manifest.storagePaths??[]})));
    this.notifications = new Notifications(this.store, this.events, this.router);
    this.approvals = new Approvals(this.store, this.events);
    this.channels = new Channels(this.store, this.router, this.events, this.triggerActions, this.deliveries);
    this.qq = new QQ(this.store, this.secrets, this.events);
    this.personas = new Personas(this.store, this.router, this.files, this.deliveries);
    this.memories = new Memories(this.store, this.router, this.files, this.retrieval);
    this.semantic = new SemanticSearch(
      this.store,
      this.router,
      this.embeddings,
      project,
      this.retrieval,
      (filter) => this.knowledge.records(filter),
      this.events,
      this.knowledge,
    );
    this.observations = new Observations(
      this.store,
      this.router,
      this.events,
      this.files,
      runtime,
      nativePath,
      this.materials,
      this.triggerActions,
      ref=>this.secrets.identity(ref),
    );
    this.reviews = new Reviews(
      this.store,
      this.router,
      this.events,
      this.files,
      this.materials,
      this.memories,
      this.clock,
      this.deliveries,
    );
    this.mailTriggers = new MailTriggers(
      this.store,
      this.router,
      this.events,
      this.clock,
      this.triggerActions,
    );
    this.extensions = new Extensions(this.store, this.plugins, {
      store: this.store, events: this.events,
    });
    this.externalMcp = new ExternalMcp(this.store, this.secrets, this.registry,
      (caller, permission) => Boolean(caller.conversationId && caller.personaId && echoToolPermissions(
        this.store, false, { conversationId: caller.conversationId, personaId: caller.personaId },
        this.plugins.characterPermissions(),
      ).has(permission)), () => this.events.emit('externalMcp.changed', {}));
    this.externalMcp.install();
    this.frontend = new FrontendCatalog(
      this.capabilities,
      this.router.inference.owner,
      this.plugins,
      this.extensions,
      () => this.events.emit('frontend.changed', {}),
    );
    const delegation = new Delegations(this.store, this.router, this.events, this.clock, this.deliveries);
    this.coordinator=installCoordinator(this.store,this.registry,()=>this.plugins.characterPermissions(),id=>delegation.config(id));
    delegation.coordination=this.coordinator;
    for (const plugin of [
      codexWorker,
      dshWorker,
      workerPlugin(acpWorkerManifest,this.router,()=>new AcpBackend(runtime,()=>this.harnessMcp),'acp-stdio'),
      new Groups(this.store, this.router, this.events).plugin(),
      chatStickPlugin(this.store, this.files, this.router),
      this.care.plugin(),
      new Reflections(this.store, this.router, this.events).plugin(),
      this.mail.plugin(),
      this.mailTriggers.plugin(),
      this.backups.plugin(),
      zoteroPlugin(this.store,this.secrets,this.files,this.knowledge),
      browserPlugin(this.store,this.router.attachments),
      computerPlugin(this.store,nativePath,runtime),
      this.approvals.plugin(),
      this.qq.plugin(),
      new MailActions(this.store, this.mail, this.approvals).plugin(),
      this.agenda.plugin(),
      this.memories.plugin(),
      this.semantic.plugin(),
      new SpeechRecognition(project, this.store, this.files, this.router.inference, this.events,undefined,this.localResources).plugin(),
      this.observations.plugin(),
      this.reviews.plugin(),
    ])
      this.plugins.add(plugin);
    for (const module of [
      { ...this.files.plugin(), component: 'knowledge', internalComponent: true },
      {
        ...new Documents(project, this.store, this.secrets,this.files).plugin(),
        component: 'knowledge',
        internalComponent: true,
      },
      { ...this.assets.plugin(), component: 'storage', internalComponent: true },
      { ...this.embeddings.plugin(), component: 'models', internalComponent: true },
      { ...this.localModels.plugin(), component: 'models', internalComponent: true },
      this.knowledge.plugin(),
      delegation.plugin(),
      modelServicesComponent(this.store, localRuntimeConfig),
      clockComponent(this.store, this.clock),
      storageComponent(this.store, this.plugins),
      this.personas.plugin(),
      { ...this.scheduler.plugin(), component: 'delegation', internalComponent: true },
      { ...this.channels.plugin(), component: 'persona', internalComponent: true },
      { ...this.notifications.plugin(), component: 'delegation', internalComponent: true },
    ])
      this.plugins.addBuiltin(module);
    this.plugins.add(
      avatarPlugin(this.store, this.router, this.events, project, nativePath, this.clock),
    );
    this.coreOperations();
    registerStarterCharacters(this);
    registerChatSetup(this);
  }
  static async create(options: {
    runtime: string;
    project: string;
    nativePath?: string;
    plugins?: string[];
  }) {
    configureNetwork();
    await mkdir(options.runtime, { recursive: true });
    invariant(
      !existsSync(join(options.runtime, 'restore-incomplete.json')),
      'restore_incomplete',
      '此目录的恢复尚未完成，请使用完整恢复的数据目录。',
    );
    const fresh = !options.plugins && !existsSync(join(options.runtime, 'echo.sqlite'));
    const app = new Application(
      options.runtime,
      options.project,
      options.nativePath ??
        join(
          options.project,
          'native',
          'target',
          'release',
          process.platform === 'win32' ? 'echo-native.exe' : 'echo-native',
        ),
    );
    try {
      if (fresh) {
        app.store.set('setup.bundledEmbedding.pending', true);
        app.store.set('knowledge.config', { strategy: 'hybrid' });
      }
      await app.extensions.load();
      const defaults = [
        'knowledge',
        ...(app.store.get('setup.bundledEmbedding.pending', false) ? ['semantic'] : []),
        'persona',
        'memory',
        'observation',
        'review',
        'avatar',
        ...(fresh ? ['chatstick'] : []),
        'groups',
        'delegation',
        'worker-codex',
        'worker-dsh',
      ];
      const intent = options.plugins
        ? Object.fromEntries(options.plugins.map((id) => [id, true]))
        : app.store.get<Record<string, boolean>>(
            'plugins.intent',
            Object.fromEntries(defaults.map((id) => [id, true])),
          );
      // Preserve configured host connections, including explicitly disabled workers.
      if (!options.plugins)
        app.store.transaction(() => {
          for (const connection of app.router.inference.connections()) {
            const kind = (
              {
                'core.codex': 'codex',
                'core.dsh': 'dsh',
                'worker-codex.provider': 'codex',
                'worker-dsh.provider': 'dsh',
              } as Record<string, string>
            )[connection.adapterId];
            if (!kind) continue;
            if (connection.adapterId.startsWith('core.'))
              app.store.put('connections', connection.id, {
                ...connection,
                adapterId: `worker-${kind}.provider`,
              });
            intent[`worker-${kind}`] ??= true;
          }
          app.store.set('plugins.intent', intent);
        });
      if (!options.plugins && !app.store.get('core.builtins.adopted', false)) {
        app.store.transaction(() => {
          // A previously disabled scheduler or channel must not resume its old work merely
          // because the management module is now always present.
          if (intent.scheduler === false)
            for (const job of app.scheduler.jobs())
              if (job.enabled) app.store.put('scheduler-jobs', job.id, { ...job, enabled: false });
          if (intent.channels === false)
            for (const binding of app.channels.bindings())
              if (binding.enabled)
                app.store.put('channel-bindings', binding.id, { ...binding, enabled: false });
          app.store.set('core.builtins.adopted', true);
        });
      }
      if (!options.plugins && !app.store.get('semantic.optionalEmbedding.v1', false)) {
        if (intent.semantic && intent.embeddings === undefined) intent.embeddings = true;
        app.store.set('plugins.intent', intent);
        app.store.set('semantic.optionalEmbedding.v1', true);
      }
      if (!options.plugins && !app.store.get('core.taskSystem.adopted.v1', false)) {
        app.store.transaction(() => {
          if (intent.delegation === false)
            for (const role of app.store.documents<{ id: string }>('personas')) {
              const old = app.store.document<any>('character-settings.delegation', role.id) ?? {};
              app.store.put('character-settings.delegation', role.id, {
                ...old,
                autonomous: false,
                reportOnCompletion: false,
              });
            }
          app.store.set('core.taskSystem.adopted.v1', true);
        });
      }
      await app.plugins.restore(intent);
      if (!options.plugins && app.store.get('setup.bundledEmbedding.pending', false)) {
        await ensureBundledEmbedding(app);
        app.store.set('setup.bundledEmbedding.pending', false);
      }
      if (!options.plugins) migrateRoleToolGrants(app.store, app.plugins.characterPermissions());
      if (!options.plugins) await app.migrateTaskRecipients();
      await app.router.inference.refresh();
      if (app.plugins.active.has('observation')) app.observations.pinExistingDestinations();
      if (!options.plugins && app.store.documents<any>('characters').some(c=>
        ['echo-starter-hina','echo-starter-miyu'].includes(c.package?.id) || app.store.get('starter.art.pending.'+c.id,false))) {
        await app.registry.call('characters.examples.refresh',{requestId:randomUUID()},internal).catch(error=>
          app.events.emit('starter.refresh.failed',{message:error instanceof Error ? error.message : String(error)}));
      }
      app.router.resumeSubmissions();
      app.deliveries.flush();
      return app;
    } catch (error) {
      await app.close().catch(() => {});
      throw error;
    }
  }
  private pluginReadiness(plugins: ReturnType<PluginManager['list']>, settings?: Record<string, Record<string, unknown>>) {
    return plugins.map((plugin) => {
          const required = plugin.settings.filter((field) => field.toolSetupHint);
          if (!required.length) return plugin;
          const validate = this.plugins.plugins.get(plugin.id)?.config?.toolSettingReady;
          const missing = required.filter(({ key }) => {
            const saved = this.store.get<Record<string, unknown>>(plugin.id + '.config', {});
            const effective = this.plugins.plugins.get(plugin.id)?.config?.schema.safeParse(saved);
            const value = (settings?.[plugin.id] ?? (effective?.success ? effective.data as Record<string, unknown> : saved))[key];
            if (validate) return !validate(key, value);
            if (typeof value === 'string') return !value.trim();
            if (Array.isArray(value)) return !value.length;
            return value == null || value === false;
          }).map((field) => field.toolSetupHint!);
          return { ...plugin, toolSetup: { missing: [...new Set(missing)] } };
        });
  }
  private coreOperations() {
    installClientManagement(this);
    const outputs: Record<string, z.ZodType> = {
      'connections.save': connectionSchema,
      'connections.delete': z.object({ deleted: z.boolean() }),
      'connections.authenticate': z.record(z.string(), z.unknown()),
      'profiles.save': modelProfileSchema,
      'profiles.delete': z.object({ deleted: z.boolean() }),
      'routes.save': z.record(id, id),
    };
    const op = (
      name: string,
      description: string,
      input: z.ZodType,
      permission: string,
      run: (v: any, c: any, s: AbortSignal) => any,
      mcp = false, roleOnly = false,
    ) =>
      this.registry.register({
        name,
        description,
        input,
        output: outputs[name] ?? z.unknown(),
        permission,
        owner: 'core',
        mcp, roleOnly,
        run,
      });
    op(
      'system.status',
      '读取 Echo 内核状态',
      z.object({}),
      'system.read',
      () => ({
        version,
        uptime: process.uptime(),
        resources: process.memoryUsage(),
        cpu: process.cpuUsage(),
        plugins: this.plugins.list(),
        extensionPoints: this.capabilities.points(),
        providers: this.capabilities.list(),
        listeners: this.events.listeners,
        scheduledAlarms: this.clock.pending,
        observation: this.plugins.active.has('observation') ? this.observations.status() : undefined,
        memoryIssue: this.store.get('semantic.lastIssue', null),
        activeRuns: this.store.unresolved().filter((r) => r.state === 'running').length,
      }),
      true,
    );
    for (const [name, view] of [['automation.catalog', undefined], ['automation.types','definition'], ['automation.instances','instances']] as const) {
      op(name, '读取自动化任务', z.object({ type:id.optional() }), 'automation.read', async (value, _caller, signal) => {
        const catalog = await this.automation.catalog(signal, view, value.type);
        if (view === 'definition') return { ...catalog, sources:this.triggerActions.sources() };
        const failures = latestFailedTaskExecutions(this.store, value.type);
        const types = catalog.types.map(type => {
          const items = type.items.map(item => {
            const personaId = item.personaId || item.settings?.personaId as string | undefined || this.store.conversation(String(item.settings?.conversationId ?? ''))?.personaId;
            const lastFailedExecutionAt = failures.get(JSON.stringify([type.id, item.id, personaId]));
            const row = { ...item, lastFailedExecutionAt };
            return personaId && !characterActive(this.store, personaId) ? {...row, state:'paused', nextAt:undefined, suspendedByCharacter:true} : row;
          });
          return view === 'instances' ? { id:type.id, items } : { ...type, items };
        });
        return { ...catalog, types, ...(view ? {} : { sources:this.triggerActions.sources() }) };
      });
    }
    op('automation.recordedTasks','读取伙伴的历史任务',z.object({personaId:id}),'automation.read',(v,caller) => {
      invariant(!caller.personaId || caller.personaId === v.personaId,'task_owner','只能读取当前伙伴的任务。');
      return recordedTasks(this.store,v.personaId);
    });
    op('automation.history', '读取任务结果及其主会话和投递记录', z.object({ type:id, id, personaId:id.optional() }), 'automation.read',
      (v,caller) => {
        invariant(!caller.personaId || !v.personaId || caller.personaId === v.personaId, 'task_owner','只能读取当前伙伴的任务。');
        const personaId = caller.personaId ?? v.personaId;
        const results = taskHistory(this.store,this.deliveries,v.type,v.id,personaId);
        const linked = new Set(results.flatMap(r => r.outputs.map(o => o.id)));
        const otherOutputs = this.deliveries.recent({ personaId,taskType:v.type,taskId:v.id }).filter(o => !linked.has(o.id))
          .map(o => ({ ...o, deliveries:this.deliveries.rows(o.id) }));
        const linkedRuns = new Set(results.map(result => result.executionRunId).filter(Boolean));
        const failures = taskExecutionFailures(this.store, v.type, v.id, personaId).filter(run => !linkedRuns.has(run.id));
        return { results, otherOutputs, failures, occurrences: occurrenceHistory(this.store, v.type, v.id, personaId) };
      });
    op('work.list', '读取伙伴的全部工作会话', z.object({ personaId: id.optional() }), 'delegation.read',
      (value, caller) => {
        invariant(!caller.personaId || !value.personaId || caller.personaId === value.personaId, 'work_owner', '只能读取当前伙伴的工作会话。');
        return this.router.workSessions.list(caller.personaId ?? value.personaId);
      });
    op('work.contextOptions', '读取插件注册的子任务上下文选项', z.object({ personaId: id, features: z.array(id).optional() }), 'delegation.read',
      async (value, _caller, signal) => {
        const role = this.store.document<{ mainConversationId: string }>('characters', value.personaId);
        const conversation = role && this.store.conversation(role.mainConversationId);
        const toolLabels: Record<string, string> = {};
        const plugins = this.plugins.list();
        for (const operation of this.registry.list(internal, true))
          toolLabels[operation.permission] ??= plugins.find(plugin => plugin.id === operation.owner)?.name ?? operation.owner;
        return { options: await this.router.workerContextOptions(value.personaId, signal, value.features), toolLabels,
          compaction: this.store.document<{ compaction?: unknown }>('character-settings.delegation', value.personaId)?.compaction ??
            conversation?.compaction ?? { triggerTokens: 256000, keepRecentPercent: 8 },
          selected: this.store.document<{ contextBlocks?: string[] }>('character-settings.delegation', value.personaId)?.contextBlocks };
      });
    op('work.cancel', '停止本次工作执行', z.object({ id }), 'delegation.write', value => {
      const work = this.store.document<{ conversationId: string }>('work-sessions', value.id);
      invariant(work, 'work_missing', '工作会话不存在。');
      this.router.workSessions.cancel(value.id);
      return { accepted: true };
    });
    op('role.capabilities', '查询本会话获准的工具、插件配置缺项及可用表达渠道；不更改设置', z.object({ search:z.string().max(120).optional() }), 'persona.read',
      async (value, caller, signal) => {
        const conversation = caller.conversationId && this.store.conversation(caller.conversationId);
        invariant(conversation && caller.personaId === conversation.personaId, 'task_owner', '需要当前伙伴会话。');
        const query = value.search?.trim().toLowerCase() ?? '';
        const role = this.store.document<{mainConversationId:string}>('characters', conversation.personaId);
        const tools = this.registry.list(internal, true);
        const effective = echoToolPermissions(this.store, false, { conversationId:conversation.id, personaId:conversation.personaId }, this.plugins.characterPermissions());
        const allowed = (permission:string) => effective.has(permission) && caller.permissions.has(permission);
        const autonomous = this.store.document<{autonomous?:boolean}>('character-settings.delegation',conversation.personaId)?.autonomous !== false;
        const direct = new Set(this.registry.list(caller,true).map(op=>op.name));
        const plugins = this.pluginReadiness(this.plugins.list()).map(plugin => {
          const owned = tools.filter(tool => tool.owner === plugin.id);
          return { id:plugin.id, name:plugin.name, enabled:plugin.enabled,
            roleFeature:plugin.characterConfigurable ? characterEnabled(this.store, conversation.personaId, plugin.id) : undefined,
            missing:'toolSetup' in plugin ? plugin.toolSetup.missing : [], tools:owned.map(tool => ({name:tool.name,granted:allowed(tool.permission) && direct.has(tool.name)})),
            taskAccess:Object.entries(plugin.agentTasks ?? {}).map(([type, access]) => ({type,
              granted:plugin.enabled && autonomous && characterEnabled(this.store,conversation.personaId,plugin.id) && allowed(access.permission) && allowed('delegation.write') && role?.mainConversationId === conversation.id,
              fields:access.fields})) };
        }).filter(plugin => (!plugin.enabled || plugin.tools.length || plugin.roleFeature !== undefined || plugin.taskAccess.length) &&
          [plugin.id,plugin.name,...plugin.tools.map(tool=>tool.name)].some(text => text.toLowerCase().includes(query)));
        const binding = this.store.binding(conversation.id);
        const backend = binding && this.router.executionBackend(this.router.profile(binding.profileId), conversation.id);
        const available = await backend?.toolCatalog?.({ permissions:conversation.permissions, principal:{conversationId:conversation.id,personaId:conversation.personaId} });
        const registered = new Set(tools.map(tool => tool.permission));
        const external = this.externalMcp.list().map(server => ({id:server.id, name:server.name,
          enabled:server.enabled, missingCredential:server.config.kind === 'deepseek' && !server.hasCredential,
          tools:server.tools.map(tool => ({name:tool.title,registered:registered.has(tool.permission),granted:allowed(tool.permission) && !this.registry.isCoordinator(caller)}))}))
          .filter(server => [server.id,server.name,...server.tools.map(tool=>tool.name)].some(name=>name.toLowerCase().includes(query)));
        return { plugins, external, lookups:this.coordinator.topics(caller), available:available?.filter(tool => tool.name.toLowerCase().includes(query)).map(tool=>tool.name),
          channels:(await this.deliveries.catalog(conversation.id,signal)).map(({id,label,style})=>({id,label,style})) };
      }, true, true);
    op('automation.manage', '在当前伙伴下查看、创建、编辑、启停或执行已注册的自动化任务',
      z.object({ action: z.enum(['list', 'save', 'pause', 'resume', 'run', 'remove']), type: id.optional(),
        id: id.optional(), settings: z.record(z.string(), z.unknown()).optional(), expected:z.record(z.string(),z.unknown()).optional(), requestId: id.optional() }),
      'delegation.write', async (value, caller, signal) => {
        const role = caller.personaId && this.store.document<{ mainConversationId: string }>('characters', caller.personaId);
        invariant(role && role.mainConversationId === caller.conversationId, 'task_owner', '请从伙伴主工作会话管理自动化任务。');
        const catalog = await this.automation.catalog(signal, undefined, value.action === 'list' ? undefined : value.type);
        const accessFor = (type: { id: string; owner: string }) => this.plugins.plugins.get(type.owner)?.manifest.agentTasks?.[type.id];
        const canManage = (type: { id: string; owner: string }) => {
          const permission = accessFor(type)?.permission ?? type.owner + '.write';
          return caller.permissions.has('*') || caller.permissions.has(permission);
        };
        const types = catalog.types.filter(type => type.scope === 'character' && characterEnabled(this.store, caller.personaId, type.owner));
        const autonomous = this.store.document<{ autonomous?: boolean }>('character-settings.delegation', caller.personaId)?.autonomous !== false;
        const belongs = (item: any) => (item.personaId ?? item.settings?.personaId) === caller.personaId;
        if (value.action === 'list') return { types: types.map(type => ({ ...type, canManage: autonomous && canManage(type), editableFields: accessFor(type)?.fields, editOnly: accessFor(type)?.editOnly, items: type.items.filter(belongs) })) };
        invariant(autonomous,
          'delegation_policy', '伙伴未获准自主创建或执行子任务。');
        const type = types.find(type => type.id === value.type);
        invariant(type && characterActive(this.store, caller.personaId), 'task_type', '此伙伴的任务类型当前不可用。');
        invariant(canManage(type), 'permission_denied', '没有管理此类任务的权限。');
        const item = type.items.find(item => item.id === value.id);
        invariant(!item || belongs(item), 'task_owner', '不能管理其他伙伴的任务。');
        const access = accessFor(type);
        if (access?.editOnly)
          invariant(item && value.action === 'save', 'permission_denied', '当前授权只允许调整已有任务的设置。');
        const taskId = value.id ?? value.requestId ?? randomUUID();
        if (value.action === 'save' || value.action === 'pause' || value.action === 'resume') {
          invariant(value.action === 'save' || item, 'task_missing', '任务不存在。');
          const changes = value.action === 'save' ? { ...value.settings } : { enabled: value.action === 'resume' };
          for (const key of Object.keys(changes)) {
            invariant(!access?.fields || access.fields.includes(key), 'permission_denied', '此字段需要在任务页面修改：' + key);
            if (['conversationId', 'reportConversationId'].includes(key)) invariant(changes[key] === role.mainConversationId, 'task_owner', '只能使用当前伙伴主会话。');
            if (key === 'id') invariant(changes.id === taskId, 'task_owner', '任务编号不一致。');
          }
          const settings = { ...changes, personaId: caller.personaId };
          invariant(!value.settings?.personaId || value.settings.personaId === caller.personaId, 'task_owner', '不能为其他伙伴创建任务。');
          const actor = { personaId: caller.personaId, conversationId: caller.conversationId, permissions: [...caller.permissions] };
          if (type.supportsPatch)
            return this.automation.mutate(type.id, { action:'save', id:taskId, settings, patch:true,
              requireExisting:Boolean(item), expected:value.expected, actor }, signal);
          // Older extension processes only understand a full settings record.
          const current = item?.persistedSettings ?? item?.settings ?? {};
          for (const [key,before] of Object.entries(value.expected ?? {}))
            invariant(isDeepStrictEqual(current[key],before) || isDeepStrictEqual(current[key],changes[key]), 'revision_conflict','任务字段已变化：' + key);
          await this.automation.mutate(type.id, {action:'save',id:taskId,settings:mergeTaskSettings(current,settings),actor},signal);
          const refreshed = await this.automation.catalog(signal,'instances',type.id);
          const saved = refreshed.types[0]?.items.find(row => row.id === taskId && belongs(row));
          invariant(saved,'task_missing','无法核对已保存的任务。');
          return {accepted:true,saved:saved.persistedSettings ?? saved.settings};
        }
        invariant(item, 'task_missing', '任务不存在。');
        return this.automation.mutate(type.id, value.action === 'remove' ? { action: 'remove', id: item.id } :
          { action: 'run', id: item.id, requestId: value.requestId ?? randomUUID() }, signal);
      }, true);
    op(
      'automation.dispatch',
      '已启用的来源插件提交自动化动作',
      triggerAction,
      'automation.dispatch',
      (v, caller, signal) => {
        invariant(caller.pluginId, 'trigger_source', '仅登记来源的插件可提交自动化动作。');
        return this.triggerActions.dispatch(v, caller.pluginId, signal);
      },
    );
    op(
      'conversations.setReference',
      '插件登记或移除对会话的持久引用',
      z.object({
        id,
        reference: z
          .object({
            conversationId: id,
            label: z.string().trim().min(1).max(160),
            role: z.enum(['channel', 'trigger', 'material', 'report']),
          })
          .nullable(),
      }),
      'conversation.reference',
      ({ id, reference }, caller) => {
        invariant(caller.pluginId, 'reference_owner', '只有插件可登记自己的引用。');
        const namespace = 'conversation-references.' + caller.pluginId;
        if (reference) {
          invariant(
            this.store.conversation(reference.conversationId),
            'missing_conversation',
            '引用的会话不存在。',
          );
          invariant(
            !this.router.isDeleting(reference.conversationId),
            'conversation_busy',
            '会话正在删除。',
          );
          this.store.put(namespace, id, reference);
        } else this.store.remove(namespace, id);
        this.events.emit('conversation.references.changed', {});
        return { saved: true };
      },
    );
    op(
      'automation.save',
      '保存一个自动化任务',
      z.object({ type: id, id, settings: z.record(z.string(), z.unknown()) }),
      'automation.write',
      (v, _c, signal) =>
        this.automation.mutate(v.type, { action: 'save', id: v.id, settings: v.settings }, signal),
    );
    op(
      'automation.remove',
      '移除一个自动化任务',
      z.object({ type: id, id }),
      'automation.write',
      (v, _c, signal) => this.automation.mutate(v.type, { action: 'remove', id: v.id }, signal),
    );
    op(
      'automation.run',
      '手动执行一次自动化任务',
      z.object({ type: id, id, requestId: id }),
      'automation.write',
      async (v, _c, signal) => {
        const catalog = await this.automation.catalog(signal);
        const item = catalog.types.find(type => type.id === v.type)?.items.find(item => item.id === v.id);
        const personaId = item?.personaId || item?.settings?.personaId as string | undefined || this.store.conversation(String(item?.settings?.conversationId ?? ''))?.personaId;
        const scopedSignal = personaId ? AbortSignal.any([signal, this.router.characterSignal(personaId)]) : signal;
        scopedSignal.throwIfAborted();
        return this.automation.mutate(v.type, { action: 'run', id: v.id, requestId: v.requestId }, scopedSignal);
      },
    );
    op('outputs.targets', '读取会话可选的输出位置', z.object({ conversationId: id.optional(), personaId: id.optional(), source:z.string().optional(), bubble:z.boolean().optional() }), 'conversation.read', async(v,_c,signal)=>{ const targets=await this.deliveries.catalog(v.conversationId ?? (v.personaId && this.store.document<{mainConversationId:string}>('characters',v.personaId)?.mainConversationId) ?? 'draft-'+v.personaId,signal,v.personaId); return {targets,defaults:defaultOutputTargets(targets, v.source ?? '', v.bubble)}; });
    op('outputs.list', '读取任务结果与各渠道投递回执', z.object({ personaId:id.optional(), taskType:id.optional(), taskId:id.optional() }), 'automation.read', async v=>{
      await this.deliveries.refreshQueued('avatar');
      return this.deliveries.recent(v).map(output=>({...output,deliveries:this.deliveries.rows(output.id)}));
    });
    op('outputs.inspect', '核对投递结果，不重新发送', z.object({}), 'automation.read', ()=>this.deliveries.refreshQueued());
    op('outputs.resolve', '人工核对后结束跟进，不重发消息', z.object({id,confirmed:z.literal(true)}), 'automation.write', v=>this.deliveries.resolve(v.id));
    op('outputs.retry', '重试一次已确认失败的投递', z.object({id,confirmed:z.literal(true)}), 'automation.write', (v,_c,signal)=>this.deliveries.retry(v.id,signal));
    op('characters.setActive', '启用或停用伙伴', z.object({ personaId: id, enabled: z.boolean(), revision: z.number().int().min(0) }), 'persona.write', (v) => {
      invariant(this.store.document('personas', v.personaId), 'persona_missing', '伙伴不存在。');
      const previous = this.store.get('character.activity.' + v.personaId, { enabled: true, revision: 0 });
      invariant(previous.revision === v.revision, 'revision_conflict', '伙伴状态已在其他窗口修改。');
      if (previous.enabled === v.enabled) return previous;
      const activity = { enabled: v.enabled, revision: previous.revision + 1, changedAt: new Date().toISOString() };
      this.store.set('character.activity.' + v.personaId, activity);
      if (!v.enabled) this.router.suspendCharacter(v.personaId);
      this.events.emit('character.activity.changed', { personaId: v.personaId, ...activity });
      this.events.emit('characters.updated', { personaId: v.personaId });
      this.events.emit('automation.changed', {});
      return activity;
    });
    op('system.bootstrap', '读取工作台配置', z.object({}), 'system.read', async () => {
      await this.router.inference.refresh();
      const plugins = this.plugins.list();
      const pluginSettings = Object.fromEntries(plugins.map((plugin) => {
        const saved = this.store.get<Record<string, unknown>>(plugin.id + '.config', {});
        const schema = this.plugins.plugins.get(plugin.id)?.config?.schema;
        const effective = schema?.safeParse(saved);
        if (effective?.success) return [plugin.id, effective.data as Record<string, unknown>];
        const defaults = schema?.safeParse({});
        return [plugin.id, { ...(defaults?.success ? defaults.data as object : {}), ...saved }];
      })) as Record<string, Record<string, unknown>>;
      return {
        version,
        clock: { timezone: configuredTimezone(this.store) },
        frontend: { pages: await this.frontend.pages() },
        extensionPackages: this.extensions.packageStatus(),
        externalMcpServers: this.externalMcp.list(),
        preferences: this.store.get('preferences', { language: 'zh-CN', accent: '#1f647a' }),
        profiles: this.router.profiles(),
        connections: this.router.inference.connections(),
        inference: {
          defaults: this.inferenceDefaults(),
          adapters: this.router.inference.adapters(),
          tasks: await this.router.inference.tasks(),
          kinds: await this.router.inference.kinds(),
          models: this.router.inference.models(),
        },
        routes: this.store.get('routes', {}),
        conversations: this.store.conversations().map((c) => {
          const last = this.store.historyPage(c.id, 1)[0];
          return {
            ...c,
            binding: this.store.binding(c.id),
            lastActiveAt: last?.createdAt ?? c.createdAt,
            lastMessage: last
              ? { text: last.text.slice(0, 140), role: last.role, source: last.source }
              : undefined,
          };
        }),
        plugins: this.pluginReadiness(plugins, pluginSettings),
        extensionPoints: this.capabilities.points(),
        providers: this.capabilities.list(),
        pluginSettings,
        personas: this.store.documents('personas'),
        characters: this.store.documents('characters'),
        characterActivities: Object.fromEntries(this.store.documents<any>('personas').map(p => [p.id, this.store.get('character.activity.' + p.id, { enabled: true, revision: 0 })])),
        groups: this.store.documents('groups'),
        pendingInteractions: this.store
          .conversations()
          .flatMap((c) => this.router.interactions.list(c.id)),
        vaults: this.files.roots(),
        workSessions: this.router.workSessions.list(),
        mailAccounts: this.store.documents<{ id: string; name: string }>('mail-accounts')
          .map(({ id, name }) => ({ id, name })),
        mcpPermissions: this.store.get('mcp.permissions', [
          'system.read',
          'memory.read',
          'knowledge.read',
          'persona.read',
          'observation.read',
          'review.read',
        ]),
        mcpAvailablePermissions: [
          ...new Set(this.registry.list(internal, true).filter((op) => !op.roleOnly).map((o) => o.permission)),
        ],
        mcpPermissionCatalog: (() => {
          const entries = new Map<string, { owners: Set<string>; tools: string[]; mainOnly?:boolean }>();
          for (const operation of this.registry.list(internal, true)) {
            const entry = entries.get(operation.permission) ?? {
              owners: new Set<string>(),
              tools: [],
            };
            entry.mainOnly = (entry.mainOnly ?? true) && Boolean(operation.mainOnly);
            entry.owners.add(operation.owner);
            entry.tools.push(operation.name);
            entries.set(operation.permission, entry);
          }
          for (const grant of this.plugins.taskGrants()) {
            if (!entries.has(grant.permission)) entries.set(grant.permission, { owners: new Set([grant.owner]), tools: ['automation.manage'], mainOnly:true });
          }
          const externalTools = new Map(this.externalMcp.list().flatMap((server) => server.tools.map((tool) => [tool.permission, {
            external: { serverId: server.id, server: server.name, tool: tool.title, available: entries.has(tool.permission) },
          }] as const)));
          return [...[...entries].map(([permission, entry]) => ({
            permission,
            scope: this.plugins.characterPermissions().has(permission)
              ? 'character'
              : 'application',
            owners: [...entry.owners],
            tools: entry.tools,
            mainOnly:entry.mainOnly,
            ...externalTools.get(permission),
          })), ...this.externalMcp.pendingPermissions().map((tool) => ({
            permission: tool.permission, scope: 'character', owners: ['external-mcp'], tools: [tool.name],
            ...externalTools.get(tool.permission),
          }))];
        })(),
      };
    });
    op('network.settings', '读取应用的模型网络配置', z.object({}), 'system.read', () =>
      this.store.get('network.models', defaultNetworkSettings));
    op('network.save', '保存应用的模型网络配置', z.object({ settings: networkSettings, expected: networkSettings }),
      'system.write', (value) => {
        const current = this.store.get('network.models', defaultNetworkSettings);
        invariant(isDeepStrictEqual(value.expected, current) || isDeepStrictEqual(value.settings, current),
          'revision_conflict', '网络设置已在其他窗口修改，请重新打开后核对。');
        this.store.set('network.models', value.settings);
        return value.settings;
      });
    op('preferences.save', '保存外观与语言', preferencesSchema, 'system.write', (v) => {
      this.store.set('preferences', v);
      this.events.emit('preferences.changed', {});
      return v;
    });
    op('models.restoreBundled', '恢复内置文本索引模型', z.object({}), 'system.write', () => ensureBundledEmbedding(this));
    op('connections.save', '保存推理连接', connectionSchema, 'system.write', async (v) => {
      const saved = await this.router.inference.saveConnection(v);
      this.events.emit('connections.changed', {});
      return saved;
    });
    op('connections.delete', '删除未使用的连接', z.object({ id }), 'system.write', async (v) => {
      invariant(
        !this.router.inference.models().some((m) => m.connectionId === v.id),
        'connection_in_use',
        '此连接仍有模型配置',
      );
      const c = this.router.inference.connections().find((c) => c.id === v.id);
      if (c) {
        const a = this.router.inference.adapter(c.adapterId);
        await this.router.backends.get(a.engine)?.releaseConnection?.(c.id);
      }
      this.store.remove('connections', v.id);
      this.events.emit('connections.changed', {});
      return { deleted: true };
    });
    op(
      'connections.models',
      '读取连接提供的可选模型',
      z.object({ id, model: z.string().max(300).default(''), refresh: z.boolean().default(false) }),
      'system.read',
      async (v) => {
        return this.router.inference.discover(
          this.router.inference.connectionProfile(v.id, v.model),
          v.refresh,
        );
      },
    );
    op(
      'profiles.reasoning',
      '读取模型支持的思考选项',
      z.object({
        profileId: id.optional(),
        connectionId: id.optional(),
        model: z.string().max(300).optional(),
        taskId: id.optional(),
        personaId: id.optional(),
        refresh: z.boolean().default(false),
        style: reasoningStyle.optional(),
        reasoningLevels: modelProfileSchema.shape.reasoningLevels,
      }),
      'system.read',
      async (v) => {
        const character =
          v.personaId &&
          this.store.document<{ mainConversationId?: string }>('characters', v.personaId);
        const boundProfile =
          v.taskId === inferenceTasks.chat && character?.mainConversationId
            ? this.store.binding(character.mainConversationId)?.profileId
            : undefined;
        const profile = v.profileId
          ? this.router.profile(v.profileId)
          : v.connectionId
            ? this.router.inference.connectionProfile(v.connectionId, v.model ?? '')
            : boundProfile
              ? this.router.profile(boundProfile)
              : v.taskId
                ? this.router.route(v.taskId, v.personaId)
                : undefined;
        invariant(profile, 'missing_profile', '请先选择推理模型。');
        const actual = { ...profile, ...(v.style ? { reasoningStyle: v.style } : {}),
          ...(v.reasoningLevels ? { reasoningLevels: v.reasoningLevels } : {}) };
        const declared = effectiveReasoning(actual);
        if (declared?.source === 'manual')
          return { model: actual.model, reasoning: declared, status: 'known' };
        try {
          const models = await this.router.inference.discover(actual, v.refresh);
          const selected = models.find((item) => item.id === profile.model);
          const reasoning = effectiveReasoning(actual, selected?.reasoning);
          return {
            model: profile.model,
            reasoning: reasoning ?? null,
            status: reasoning ? 'known' : selected ? 'unknown' : 'not-listed',
          };
        } catch (error) {
          const reasoning = this.router.inference.cachedReasoning(actual);
          return {
            model: profile.model,
            reasoning: reasoning ?? null,
            status: reasoning ? 'known' : 'unavailable',
            issue: (error as Error).message,
            cached: !!reasoning && reasoning.source !== 'manual' && reasoning.source !== 'catalog',
          };
        }
      },
    );
    op('models.resources', '读取本地模型资源状态',z.object({}),'system.read',()=>this.localResources.status());
    op('models.release', '释放空闲本地模型',z.object({}),'local-models.write',()=>this.localResources.releaseIdle());
    const probeSignature = async (profile: ReturnType<Router['profile']>) => {
      const version = await this.secrets.revision(profile.apiKeyRef);
      return createHash('sha256').update(JSON.stringify([profile, version])).digest('hex');
    };
    op('profiles.lastGenerationTest', '读取上次伙伴对话测试', z.object({ id }), 'system.read', async ({ id }) => {
      const last = this.store.document<{ signature: string; result: unknown }>('model-generation-tests', id);
      if (!last) return null;
      return { current: last.signature === await probeSignature(this.router.profile(id)), result: last.result };
    }, false);
    const testSavedGeneration = async (profileId: string, signal: AbortSignal) => {
      const model = this.router.inference.models().find(model => model.id === profileId);
      invariant(model?.generation.enabled, 'missing_model', '请选择已保存并启用生成能力的模型。');
      const profile = this.router.profile(profileId);
      invariant(['api', 'pi'].includes(profile.kind), 'model_test_unsupported',
        '此接入器通过服务设置检查其原生运行环境。');
      const signature = await probeSignature(profile);
      const startedAt = new Date().toISOString();
      let probe;
      try { probe = await this.api.checkGeneration(profile, signal); }
      catch (error) {
        signal.throwIfAborted();
        probe = { ok: false, toolCall: false, continued: false, textReceived: false,
          reasoningRequest: { sent: false, fields: [], accepted: false },
          error: error instanceof EchoError ? error.message : '推理测试未收到完整回复。请检查 API 协议、凭据和模型。' };
      }
      const result = { ...probe, at: new Date().toISOString(), model: profile.model, protocol: profile.protocol };
      const latest = this.store.document<{ startedAt: string }>('model-generation-tests', profileId);
      if ((!latest || latest.startedAt <= startedAt) && this.store.document('profiles', profileId))
        this.store.put('model-generation-tests', profileId, { startedAt, signature, result });
      return result;
    };
    op('profiles.testGeneration', '测试当前模型配置的对话、工具与图像能力',
      z.object({ id }), 'system.read', (v, _caller, signal) => testSavedGeneration(v.id, signal), false);
    op('connections.test', '测试服务是否可用', z.object({ id, generation: z.boolean().default(false) }), 'system.read', async (v, _caller, signal) => {
      const connection = this.router.inference.connections().find((item) => item.id === v.id);
      invariant(connection, 'missing_connection', '连接不存在。');
      const adapter = this.router.inference.adapter(connection.adapterId);
      const configured = this.router.inference.models().filter(model => model.connectionId === connection.id && model.generation.enabled);
      if (v.generation) {
        invariant(configured.length === 1, 'model_test_selection_required', '请在模型设置中选择要测试的生成模型。');
        return testSavedGeneration(configured[0].id, signal);
      }
      if (['api', 'pi'].includes(adapter.engine)) {
        const models = await this.router.inference.discover(this.router.inference.connectionProfile(v.id), true, signal);
        return { ok: true, kind: 'api', verified: 'upstream', modelCount: models.length, models };
      }
      const profile = configured[0] ? this.router.profile(configured[0].id) : this.router.inference.connectionProfile(v.id);
      const backend = this.router.backends.get(adapter.engine);
      if (backend?.checkConnection) return backend.checkConnection(profile);
      if (this.capabilities.list('core.inference.check-connection@1').some(p => p.id === adapter.id && p.state === 'active'))
        return this.capabilities.invoke(this.router.inference.owner, 'core.inference.check-connection@1', adapter.id, { connection }, signal);
      return { ok: false, kind: adapter.family, transport: adapter.engine, verified: 'unverified', detail: '此接入器尚未提供连接检查' };
    });
    op('inference.options', '读取可用模型和执行器选项', z.object({}), 'system.read', async () => {
      await this.router.inference.refresh();
      return {
        profiles: this.router.profiles(),
        services:this.router.inference.connections().map(({id,name,adapterId,config})=>{
          let destination='';
          try { destination=new URL(String(config.endpoint)).origin; } catch {}
          return {id,name,adapterId,destination};
        }),
        adapters: this.router.inference
          .adapters()
          .map(({ id, label, owner, workerOnly, generation, embedding, engine }) => ({
            id, engine,
            label,
            owner,
            workerOnly,
            generation,
            embedding,
          })),
        tasks: await this.router.inference.tasks(),
        defaults: this.inferenceDefaults(),
      };
    });
    op('inference.references', '读取模型的配置引用', z.object({ id }), 'system.read', async (v, caller, signal) => {
      const refs = this.router.inference.references(v.id);
      if (caller.kind === 'mcp' || !this.registry.allowed(caller, 'automation.read')) return refs;
      const roles = this.inferenceDefaults();
      const catalog = await this.automation.catalog(signal);
      for (const type of catalog.types) for (const item of type.items) {
        const settings = item.settings ?? {};
        const owner = item.personaId ?? String(settings.personaId ?? '');
        const role = roles[owner];
        if (!role) continue;
        const fields = modelFieldsForTask(type.fields, settings);
        const policy = fields.some(f => f.kind === 'execution') ? characterSettings(this.store, owner, 'delegation', {}) : undefined;
        if (fields.some(f => configuredTaskModel(f, settings, role.main, role.routes, policy).profileId === v.id)) {
          const name = this.store.document<{ name: string }>('personas', owner)?.name;
          refs.push({ id: type.id + ':' + item.id, kind: 'task', label: [name, item.name].filter(Boolean).join(' · ') });
        }
      }
      return refs;
    }, false);
    op('profiles.save', '保存模型配置', modelProfileSchema, 'system.write', async (v) => {
      const previous = this.router.inference.models().find((model) => model.id === v.id);
      const connection = this.router.inference
        .connections()
        .find((item) => item.id === v.connectionId);
      if (
        connection?.adapterId === 'worker-codex.provider' &&
        previous?.connectionId === connection.id &&
        previous.options.contextWindowTokens !== v.options.contextWindowTokens
      )
        await this.router.backends.get('codex')?.releaseConnection?.(connection.id);
      const saved = await this.router.inference.saveModel(v);
      this.events.emit('models.changed', {});
      return saved;
    });
    op('profiles.delete', '删除未绑定的推理后端', z.object({ id }), 'system.write', (v) => {
      invariant(
        !this.store.conversations().some((c) => this.store.binding(c.id)?.profileId === v.id),
        'backend_bound',
        '请先切换使用此后端的会话。',
      );
      invariant(
        !this.store.unresolved().some((r) => r.profileId === v.id),
        'backend_busy',
        '模型仍有未核对的运行',
      );
      invariant(
        !this.router.inference.references(v.id).length,
        'model_referenced',
        '此模型仍被伙伴或任务使用，请先更换这些配置中的模型。',
      );
      this.store.remove('profiles', v.id);
      this.store.remove('model-generation-tests', v.id);
      const routes = this.store.get<Record<string, string>>('routes', {});
      for (const [task, model] of Object.entries(routes)) if (model === v.id) delete routes[task];
      this.store.set('routes', routes);
      this.events.emit('models.changed', {});
      this.events.emit('routes.changed', {});
      return { deleted: true };
    });
    op(
      'connections.authenticate',
      '使用宿主公开接口检查账号或启动登录',
      z.object({
        id,
        action: z.enum(['status', 'login', 'cancel']),
        loginId: z.string().optional(),
      }),
      'system.write',
      async (v) => {
        const connection = this.router.inference.connections().find((c) => c.id === v.id);
        invariant(connection, 'missing_connection', '连接不存在');
        const adapter = this.router.inference.adapter(connection.adapterId);
        const profile = profileSchema.parse({
            ...connection.config,
            id: connection.id,
            connectionId: connection.id,
            adapterId: connection.adapterId,
            name: connection.name,
            kind: adapter.engine,
          }),
          backend = this.router.backend(profile);
        invariant(backend.authenticate, 'auth_unsupported', '此后端请使用配置的凭据引用');
        if (v.action !== 'status')
          invariant(
            !this.store
              .unresolved()
              .some((r) =>
                this.router.inference
                  .models()
                  .some((m) => m.id === r.profileId && m.connectionId === v.id),
              ),
            'backend_busy',
            '请先处理此后端的运行',
          );
        return backend.authenticate(profile, v.action, v.loginId);
      },
    );
    op(
      'routes.save',
      '为各类任务选择推理后端',
      z.record(id, id.nullable()),
      'system.write',
      async (v) => {
        const tasks = await this.router.inference.tasks(),
          routes = this.store.get<Record<string, string>>('routes', {});
        for (const [taskId, modelId] of Object.entries(v)) {
          const task = tasks.find((t) => t.id === taskId);
          invariant(task, 'task_unavailable', '任务当前不可用：' + taskId);
          invariant(
            task.scope !== 'character',
            'route_scope',
            '伙伴级推理任务需在伙伴配置中设置。',
          );
          if (modelId) {
            const model = this.router.inference.models().find((m) => m.id === modelId);
            invariant(
              model && this.router.inference.compatible(model, task),
              'route_capability',
              '模型能力不符合任务要求',
            );
            routes[taskId] = String(modelId);
          } else delete routes[taskId];
        }
        this.store.set('routes', routes);
        this.events.emit('routes.changed', {});
        return routes;
      },
    );
    op(
      'credentials.status',
      '读取凭据配置状态，不返回密钥',
      z.object({ reference: z.string().max(150) }),
      'credentials.write',
      (v) => this.secrets.status(v.reference),
    );
    op(
      'credentials.save',
      '把凭据存入本机受保护存储',
      z.object({ reference: id, secret: z.string().min(1).max(16000) }),
      'credentials.write',
      async (v) => {
        await this.secrets.set(v.reference, v.secret);
        return { saved: true, reference: v.reference };
      },
    );
    op(
      'plugins.enable',
      '启用或停用功能插件',
      z.object({ id, enabled: z.boolean() }),
      'system.write',
      async (v) => {
        try {
          v.enabled ? await this.plugins.enable(v.id) : await this.plugins.disable(v.id);
          if (v.enabled) await this.migrateTaskRecipients();
          if (v.enabled && ['avatar','chatstick'].includes(v.id) && this.store.documents<any>('characters').some(role=>this.store.get('starter.art.pending.'+role.id,false)))
            await this.registry.call('characters.examples.refresh',{requestId:randomUUID()},internal);
        } finally {
          this.store.set('plugins.intent', Object.fromEntries(this.plugins.intent));
          this.events.emit('plugins.changed', {});
        }
        return this.plugins.list();
      },
    );
    op(
      'plugins.install',
      '明确授权后加载本地扩展目录',
      z.object({ directory: z.string().min(1), confirmed: z.literal(true) }),
      'system.write',
      (v) => this.extensions.install(v.directory, v.confirmed),
    );
    op(
      'plugins.package.inspect',
      '检查插件包及权限，不执行代码',
      z.object({ path: z.string() }),
      'system.read',
      (v) => this.extensions.inspectPackage(v.path),
    );
    op(
      'plugins.package.install',
      '安装已检查的插件包，更新在下次启动生效',
      z.object({ path: z.string(), sha256: z.string(), confirmed: z.literal(true) }),
      'system.write',
      (v) => this.extensions.installPackage(v.path, v.sha256),
    );
    op(
      'plugins.package.rollback',
      '恢复上一插件版本，下次启动生效',
      z.object({ id, confirmed: z.literal(true) }),
      'system.write',
      (v) => this.extensions.rollbackPackage(v.id),
    );
    op('frontend.pages', '读取已启用插件的页面', z.object({}), 'system.read', () =>
      this.frontend.pages(),
    );
    op('plugins.package.uninstall', '卸载独立扩展并保留配置与数据', z.object({ id, confirmed: z.literal(true) }), 'system.write', async (v) => {
      const result = await this.extensions.uninstall(v.id); this.events.emit('plugins.changed', {}); return result;
    });
    op('frontend.content', '打开插件页面', z.object({ id }), 'system.read', (v) =>
      this.frontend.content(v.id),
    );
    op(
      'frontend.mount',
      '创建隔离的插件页面',
      z.object({ id, bridge: z.string().uuid(), personaId: id.optional() }),
      'system.read',
      (v) => this.frontend.mount(v.id, v.bridge, v.personaId),
    );
    op(
      'frontend.invoke',
      '使用页面所属插件的权限执行操作',
      z.object({
        pageId: id,
        operation: z.string().max(200),
        input: z.unknown(),
        personaId: id.optional(),
      }),
      'system.read',
      (v, _caller, signal) =>
        this.frontend.invoke(v.pageId, v.operation, v.input, v.personaId, signal),
    );
    op(
      'settings.save',
      '保存插件的声明式设置',
      z.object({
        pluginId: id,
        value: z.record(z.string(), z.unknown()),
      }),
      'system.write',
      (v) => {
        const schema = this.plugins.plugins.get(v.pluginId)?.config?.schema;
        const parsed =
          v.pluginId === 'mcp'
            ? z.object({ permissions: z.array(z.string()).max(100) }).parse(v.value)
            : schema
              ? schema.parse(v.value)
              : this.extensions.settings(v.pluginId, v.value);
        if (v.pluginId === 'review')
          new Intl.DateTimeFormat('en', { timeZone: (parsed as any).timezone });
        this.store.set(
          v.pluginId === 'mcp' ? 'mcp.permissions' : v.pluginId + '.config',
          v.pluginId === 'mcp' ? (parsed as any).permissions : parsed,
        );
        this.events.emit('settings.changed', { pluginId: v.pluginId });
        return parsed;
      },
    );
    op(
      'conversations.create',
      '创建独立会话',
      conversationSchema.omit({ permissions: true }),
      'conversation.write',
      (v) => {
        const conversation: Conversation = {
          ...v,
          id: randomUUID(),
          createdAt: new Date().toISOString(),
        };
        this.store.saveConversation(conversation);
        this.events.emit('conversation.created', { id: conversation.id });
        return conversation;
      },
    );
    op(
      'conversations.update',
      '修改会话标题、人格注入和思考强度',
      z.object({
        id,
        title: z.string().min(1).max(160).optional(),
        personaId: id.optional(),
        injection: z.boolean().optional(),
        reasoning: reasoning.optional(),
      }),
      'conversation.write',
      (v) => {
        const old = this.store.conversation(v.id);
        invariant(old, 'missing_conversation', v.id);
        invariant(!this.router.workSessions.list().some(work => work.conversationId === v.id && work.origin.type !== 'delegation'),
          'work_managed', '请在来源自动化任务中修改执行设置。');
        invariant(
          !v.personaId || v.personaId === old.personaId || !managedConversation(this.store, old),
          'managed_conversation',
          '伙伴管理的会话不能直接更换伙伴。',
        );
        const conversation = { ...old, ...v };
        this.store.saveConversation(conversation);
        this.events.emit('conversation.updated', { id: conversation.id });
        return conversation;
      },
    );
    op(
      'conversations.permissions',
      '为单个会话设置宿主权限',
      z.object({ id, permissions: conversationPermissions }),
      'conversation.write',
      (v, caller) => {
        invariant(caller.kind === 'ui', 'permission_actor', '请在会话工作台修改宿主权限。');
        const old = this.store.conversation(v.id);
        invariant(old, 'missing_conversation', v.id);
        invariant(
          !managedConversation(this.store, old),
          'managed_conversation',
          '请在编辑伙伴的运行方式或 Worker 配置中修改权限。',
        );
        invariant(
          !this.router.isBusy(v.id) && !this.store.unresolved(v.id).length,
          'conversation_busy',
          '请在当前会话结束后修改权限。',
        );
        const permissions = conversationPermissions.parse(v.permissions);
        if (permissions.projectDirectory)
          permissions.projectDirectory = projectRoot(permissions.projectDirectory, this.runtime);
        const conversation = { ...old, permissions };
        this.store.saveConversation(conversation);
        this.events.emit('conversation.updated', { id: v.id });
        return conversation;
      },
    );
    op(
      'conversations.interactions',
      '读取本会话等待处理的宿主请求',
      z.object({ id }),
      'conversation.read',
      (v, caller) => {
        invariant(caller.kind === 'ui', 'permission_actor', '请在会话工作台查看宿主请求。');
        return this.router.interactions.list(v.id);
      },
    );
    op(
      'conversations.toolCatalog',
      '读取会话实际可用的工具',
      z.object({ id }),
      'conversation.read',
      async (v, caller) => {
        const conversation = this.store.conversation(v.id);
        invariant(caller.kind === 'ui' && conversation, 'missing_conversation', v.id);
        const binding = this.store.binding(v.id);
        if (!binding) return { runtime: 'pi', tools: [] };
        const profile = this.router.profile(binding.profileId),
          backend = this.router.executionBackend(profile, v.id);
        return {
          runtime: backend.kind,
          projectDirectory: conversation.permissions?.projectDirectory,
          tools:
            (await backend.toolCatalog?.({
              permissions: conversation.permissions,
              principal: { conversationId: v.id, personaId: conversation.personaId },
            })) ?? [],
        };
      },
    );
    op(
      'conversations.tools',
      '检查会话的 Echo MCP 工具',
      z.object({ id }),
      'conversation.read',
      (v, caller) => {
        invariant(
          caller.kind === 'ui' && this.store.conversation(v.id),
          'missing_conversation',
          v.id,
        );
        const binding = this.store.binding(v.id);
        const profile = binding
          ? this.router.profile(binding.profileId)
          : this.router.route(inferenceTasks.chat);
        invariant(
          profile.kind === 'codex',
          'tool_catalog_unavailable',
          '此接入器没有可读的宿主工具清单。',
        );
        return (this.router.backends.get('codex') as CodexBackend).availableEchoTools(
          profile,
          binding?.sessionId,
          {
            conversationId: v.id,
            personaId: this.store.conversation(v.id)!.personaId,
          },
        );
      },
    );
    op(
      'conversations.answer',
      '在会话工作台回应宿主请求',
      z.object({ id, interactionId: id, answer: hostAnswerSchema }),
      'conversation.write',
      (v, caller) => {
        invariant(caller.kind === 'ui', 'permission_actor', '只有会话工作台可以回应宿主请求。');
        return this.router.interactions.answer(v.id, v.interactionId, v.answer);
      },
    );
    op(
      'conversations.references',
      '检查删除会话前需要解除的绑定',
      z.object({ id }),
      'conversation.read',
      (v) => this.conversationReferences(v.id),
    );
    op(
      'conversations.delete',
      '归档宿主会话并删除 Echo 中的会话记录',
      z.object({ id, confirmed: z.literal(true) }),
      'conversation.write',
      (v, _c, s) =>
        this.router.deleteConversation(
          v.id,
          () => {
            const references = this.conversationReferences(v.id);
            invariant(
              !references.some((ref) => ref.blocksDeletion),
              'conversation_referenced',
              '请先解除以下绑定：' +
                references
                  .filter((ref) => ref.blocksDeletion)
                  .map((r) => r.label)
                  .join('、'),
            );
          },
          s,
        ),
    );
    op(
      'conversations.messages',
      '读取规范会话记录',
      z.object({
        id,
        after: z.number().int().min(0).default(0),
        before: z.number().int().min(1).optional(),
        latest: z.boolean().default(true),
        view: z.enum(['session', 'dialogue']).default('session'),
        limit: z.number().int().min(1).max(1000).default(200),
      }),
      'conversation.read',
      (v) => ({
        busy: this.router.isBusy(v.id),
        ...this.store.conversationPage(v.id, v.limit, {
          dialogue: v.view === 'dialogue',
          ...(v.latest && !v.after ? { before: v.before } : { after: v.after }),
        }),
        binding: this.store.binding(v.id),
        inputs: this.router.inputs(v.id),
      }),
      true,
    );
    op(
      'conversations.bind',
      '切换此会话唯一推理后端',
      z.object({ id, profileId: id }),
      'conversation.write',
      (v, _c, s) => {
        const conversation = this.store.conversation(v.id);
        invariant(conversation, 'missing_conversation', v.id);
        invariant(
          !managedConversation(this.store, conversation) ||
            this.store.binding(v.id)?.profileId === v.profileId,
          'managed_conversation',
          '请在编辑伙伴的运行方式或 Worker 配置中修改推理后端。',
        );
        return this.router.bind(v.id, v.profileId, s);
      },
    );
    op(
      'conversations.send',
      '在会话中发送一条消息',
      z.object({
        conversationId: id,
        text: z.string().max(100000),
        requestId: id,
        reasoning: reasoning.optional(),
        bubble: z.boolean().default(false),
        workSession: z.literal(true).optional(),
        attachmentIds: z.array(id).max(4).optional(),
      }),
      'conversation.write',
      (v) => this.router.enqueue(v),
    );
    op(
      'conversations.steer',
      '给当前运行补充指令',
      z.object({
        conversationId: id,
        runId: id,
        requestId: id,
        text: z.string().min(1).max(24000),
        workSession: z.literal(true).optional(),
        attachmentIds: z.array(id).max(4).optional(),
      }),
      'conversation.write',
      (v) => this.router.steer(v),
    );
    op('conversations.retryCompactionInput', '继续在压缩阶段失败的用户输入',
      z.object({ runId: id, confirmed: z.literal(true) }), 'conversation.write', (v, caller) => {
        invariant(caller.kind === 'ui' || caller.kind === 'cli', 'retry_unavailable', '需由用户确认继续。');
        return this.router.retryCompactionInput(v.runId);
      });
    op(
      'conversations.cancelInput',
      '移除尚未执行的排队消息',
      z.object({ conversationId: id, requestId: id }),
      'conversation.write',
      (v) => this.router.cancelInput(v.requestId, v.conversationId),
    );
    op(
      'conversations.resolveInput',
      '人工核对补充消息的未知结果，不重发',
      z.object({ conversationId: id, requestId: id, confirmed: z.literal(true) }),
      'conversation.write',
      (v) => {
        const key = 'steer-' + v.requestId,
          receipt = this.store.receipt(key);
        invariant(
          receipt && receipt.conversationId === v.conversationId && receipt.state === 'unknown',
          'input_state',
          '仅可核对当前会话结果未知的补充消息。',
        );
        this.store.saveReceipt(key, { ...receipt, state: 'resolved' });
        this.events.emit('input.changed', { conversationId: v.conversationId });
        return { resolved: true };
      },
    );
    op(
      'conversations.attach',
      '为会话添加文件或图片',
      attachmentInput,
      'conversation.write',
      (v) => this.router.attachments.add(v.conversationId, v.name, v.mediaType, v.data),
    );
    op(
      'conversations.attachProjectFile',
      '引用当前项目中的文件',
      z.object({ conversationId: id, path: z.string().min(1).max(4096) }),
      'conversation.write',
      (v) => this.router.attachments.projectFile(v.conversationId, v.path),
    );
    op('conversations.downloadAttachment', '读取已附在当前会话的文件',
      z.object({ conversationId: id, attachmentId: id }), 'conversation.read',
      (v, caller) => {
        invariant(caller.kind === 'ui', 'permission_actor', '请在会话中打开附件。');
        return this.router.attachments.download(v.conversationId, v.attachmentId);
      });
    op('conversations.revealAttachment', '在文件夹中显示会话附件',
      z.object({ conversationId: id, attachmentId: id }), 'conversation.read', (v, caller) => {
        invariant(caller.kind === 'ui', 'permission_actor', '请在会话中打开附件。');
        return this.router.attachments.reveal(v.conversationId, v.attachmentId);
      });
    op('conversations.publishFile', '将当前项目中的文件保存为可通过 echo_respond 的 attachmentIds 交付的快照',
      z.object({ path: z.string().min(1).max(4096) }), 'files.read', (v, caller) => {
        invariant(caller.conversationId, 'missing_conversation', '此操作需要会话身份。');
        return this.router.attachments.projectFile(caller.conversationId, v.path, true);
      }, true);
    op('runs.items', '读取运行过程', z.object({ runId: id }), 'conversation.read', (v) =>
      this.router.execution.list(v.runId),
    );
    op(
      'conversations.cancel',
      '请求取消此会话当前运行',
      z.object({ id }),
      'conversation.write',
      (v) => {
        this.router.cancel(v.id);
        return { requested: true };
      },
    );
    op(
      'conversations.export',
      '导出带来源的完整记录',
      z.object({ id }),
      'conversation.read',
      (v) => ({
        format: 'echo-conversation-v1',
        conversation: this.store.conversation(v.id),
        messages: this.store.allMessages(v.id),
      }),
    );
    op(
      'conversations.import',
      '导入 Echo 的带作者记录',
      z.object({
        format: z.literal('echo-conversation-v1'),
        conversation: conversationSchema,
        messages: z
          .array(
            z.object({
              role: z.enum(['user', 'assistant', 'system', 'tool']),
              source: z.enum([
                'human',
                'chat',
                'observation',
                'care',
                'review',
                'import',
                'tool',
                'notification',
              ]),
              text: z.string(),
              createdAt: z.string(),
              meta: z.record(z.string(), z.unknown()).default({}),
            }),
          )
          .max(100000),
      }),
      'conversation.write',
      (v) => {
        const conversation: Conversation = {
          ...v.conversation,
          id: randomUUID(),
          createdAt: new Date().toISOString(),
        };
        this.store.transaction(() => {
          this.store.saveConversation(conversation);
          for (const m of v.messages)
            this.store.append(conversation.id, m.role, m.source, m.text, undefined, {
              ...m.meta,
              originalCreatedAt: m.createdAt,
            });
        });
        return conversation;
      },
    );
    op(
      'runs.list',
      '查看执行结果和未知运行',
      z.object({ conversationId: id.optional() }),
      'conversation.read',
      (v) =>
        this.store.runs().filter((r) => !v.conversationId || r.conversationId === v.conversationId),
    );
    op(
      'runs.reconcile',
      '通过后端公开接口核对结果',
      z.object({ id }),
      'conversation.write',
      (v, _c, s) => this.router.reconcile(v.id, s),
    );
    op(
      'runs.resolve',
      '人工确认未知运行已处理',
      z.object({ id, confirmed: z.literal(true) }),
      'conversation.write',
      (v) => this.router.resolveUnknown(v.id),
    );
  }
  private inferenceDefaults() {
    return Object.fromEntries(
      this.store
        .documents<{ id: string; mainConversationId: string; routes: Record<string, string> }>(
          'characters',
        )
        .map((role) => [
          role.id,
          {
            main: this.store.binding(role.mainConversationId)?.profileId ?? '',
            routes: role.routes ?? {},
          },
        ]),
    );
  }
  bindHarnessMcp(
    bridge: HarnessMcpProvider | undefined,
  ) {
    this.harnessMcp = bridge;
    (this.router.backends.get('dsh') as DshBackend | undefined)?.setEchoMcp?.(bridge);
  }
  private conversationReferences(conversationId: string) {
    const references=this.plugins.list().flatMap((module) => {
      const bundled = this.plugins.plugins.get(module.id)?.references?.(conversationId) ?? [];
      const external = this.store
        .documents<{
          conversationId: string;
          label: string;
          role: 'channel' | 'trigger' | 'material' | 'report';
        }>('conversation-references.' + module.id)
        .filter((ref) => ref.conversationId === conversationId)
        .map((ref) => ({ label: ref.label, role: ref.role, page: 'plugins' }));
      const references: import('../../packages/kernel/registry.ts').ConversationReference[] = [
        ...bundled,
        ...external,
      ];
      return references.map((ref) => ({
        ...ref,
        page: module.enabled ? ref.page : 'plugins',
        enabled: module.enabled && ref.enabled !== false,
        blocksDeletion: ref.blocksDeletion !== false,
        type: module.enabled ? ref.type : undefined,
      }));
    });
    return [...references,...this.deliveries.references(conversationId)];
  }
  private async migrateTaskRecipients() {
    const signal = new AbortController().signal;
    const providers = this.capabilities.list('core.automation.types@1').filter(p => p.state === 'active');
    for (const provider of providers) {
      const marker = 'outputs.explicitRecipients.v2.' + provider.id;
      if (this.store.get(marker, false)) continue;
      const catalog = await this.automation.catalog(signal, undefined, provider.id);
      if (catalog.unavailable.length || !catalog.types.length) continue;
      const type = catalog.types[0], field = type.fields.find(f => f.kind === 'outputs');
      let complete = true;
      for (const item of field ? type.items : []) {
        const settings = item.persistedSettings ?? item.settings;
        if (!field || !settings || settings[field.key] !== undefined) continue;
        const conversationId = String(settings.conversationId || settings.reportConversationId || '');
        if (!this.store.conversation(conversationId)) continue;
        const source = (field.outputSourceField && field.outputSources?.[String(settings[field.outputSourceField])]) || field.outputSource || 'notification';
        try {
          const available = await this.deliveries.catalog(conversationId, signal, undefined, { requireComplete: true });
          const ids = new Set([...defaultOutputTargets(available, source, field.legacyBubble ?? Boolean(settings.bubble)),
            ...this.channels.legacyRecipients(conversationId, [source])]);
          const targets = [...available.map(t => t.id).filter(id => ids.delete(id)), ...ids];
          await this.automation.mutate(type.id, type.supportsPatch
            ? { action: 'save', id: item.id, patch: true, requireExisting: true, expected: { [field.key]: undefined }, settings: { [field.key]: targets } }
            : { action: 'save', id: item.id, settings: { ...settings, [field.key]: targets } }, signal);
        } catch (error) {
          complete = false;
          this.events.emit('automation.migration.deferred', { type: type.id, id: item.id, reason: String(error) });
        }
      }
      if (complete) this.store.set(marker, true);
    }
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    const errors: unknown[] = [];
    for (const close of [
      () => this.lifecycle.close(),
      () => this.deliveries.close(),
      () => this.plugins.close(),
      () => this.router.close(),
      () => this.externalMcp.close(),
      () => this.modelNetwork.close(),
      () => this.clock.close(),
    ])
      try {
        await close();
      } catch (e) {
        errors.push(e);
      }
    try {
      if (errors.length)
        this.store.set('shutdown.issue', {
          at: new Date().toISOString(),
          message: errors.map(String).join('; ').slice(0, 2000),
        });
    } finally {
      this.store.close();
    }
    if (errors.length) throw errors[0];
  }
}
