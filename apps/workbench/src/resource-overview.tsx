import { modelLocation } from './model-location.ts';
import { ModelChoice } from './model-choice.tsx';
import { lazy } from 'react';
const BackendServices = lazy(() => import('./backends-view.tsx'));
import { ModelDialog } from './model-dialog.tsx';
import { useEffect, useState } from 'react';
import { isBundledEmbedding, modelDisplayName } from '../../../packages/contracts/model-services.ts';
import { Button, useConfirm } from './ui.tsx';
import { KeyEditor, type Usage, locations, requiredRefs, deletionHint, confirmModelRemoval } from './model-key.tsx';
import { rpc } from './client.ts';
import { useApp } from './workbench-context.ts';
import { t } from './i18n.ts';

const bytes = (n: number) =>
  n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + ' GiB' : (n / 1024 ** 2).toFixed(1) + ' MiB';
export default function ResourceOverview({ plugins = false }: { plugins?: boolean }) {
  const { data, act, setPage } = useApp();
  const current = data.routes?.['core.chat'] ?? '';
  const [chosen, pick] = useState<string>(),
    [editor, open] = useState<any>(),
    [dirty, mark] = useState(false);
  const [expected, expect] = useState(current);
  const [usage, show] = useState<Usage>(),
    [runtime, stats] = useState<any>(),
    [error, warn] = useState('');
  const [search, filter] = useState(''),
    [unused, onlyUnused] = useState(false);
  const [credential, edit] = useState<any>(),
    [revision, bump] = useState(0);
  const confirm = useConfirm();
  const models: any[] = data.inference.models;
  const connections: any[] = data.connections;
  const refresh = () => bump((r) => r + 1);
  useEffect(() => {
    let alive = true;
    warn('');
    show(undefined);
    rpc('inference.usage')
      .then((r) => {
        if (alive) show(r);
      })
      .catch((e) => {
        if (alive) warn(e.message);
      });
    rpc('models.resources')
      .then((r) => {
        if (alive) stats(r);
      })
      .catch(() => {
        if (alive) stats(undefined);
      });
    return () => {
      alive = false;
    };
  }, [revision]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = (e: any) => {
      if (
        !/^(connections|models|characters|routes|binding|plugins|automation|knowledge\.pipeline)\./.test(
          e.detail?.type,
        )
      )
        return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    };
    window.addEventListener('echo-event', update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('echo-event', update);
    };
  }, []);
  const remove = async (item: any, model: boolean) => {
    if (model) {
      try {
        const refs=await rpc<Usage['models'][string]>('inference.references',{id:item.id});
        const issue=deletionHint(refs,data,item.id);
        if (issue) {warn(issue);return;}
        const request=await confirmModelRemoval(item,refs,confirm);
        if(request) { await act(()=>rpc('profiles.delete',request),t('模型已删除')); refresh(); }
      } catch(e) {warn((e as Error).message)}
      return;
    }
    if (
      !(await confirm({
        title: t('删除服务'),
        description: [item.name, t('只移除未使用的配置，保留本地文件。')].join(' · '),
        danger: true,
        confirmLabel: t('删除'),
      }))
    )
      return;
    await act(() => rpc('connections.delete', { id: item.id }), t('已删除'));
    refresh();
  };
  const area = plugins ? 'plugins' : 'application';
  const title = plugins ? '插件模型' : '应用模型';
  const query = search.toLowerCase().trim();
  const inUse = (id: string) => id === current || Boolean(usage?.models[id]?.length);
  const locate = (model: any, c: any, adapter: any) => modelLocation(data, usage, c, adapter, model);
  const pluginLabel = (id: string) => t(data.plugins.find((p: any) => p.id === id)?.name ?? id);
  const shared = models.filter((m) => {
    const c = connections.find((c) => c.id === m.connectionId);
    return (
      c &&
      locate(
        m,
        c,
        data.inference.adapters.find((a: any) => a.id === c.adapterId),
      ).shared
    );
  });
  const belongs = (model: any) => {
    const c = connections.find((v) => v.id === model.connectionId);
    return (
      !!c &&
      locate(
        model,
        c,
        data.inference.adapters.find((a: any) => a.id === c.adapterId),
      ).area === area
    );
  };
  const areaModels = models.filter(belongs);
  const areaIds = new Set(areaModels.map((m) => m.id));
  const sections = connections
    .map((c) => {
      const adapter = data.inference.adapters.find((a: any) => a.id === c.adapterId);
      const own = models.filter((m) => m.connectionId === c.id);
      const matches = (s: string) => s.toLowerCase().includes(query);
      const visible = own.filter(
        (m) =>
          locate(m, c, adapter).area === area &&
          (!unused || (!!usage && !inUse(m.id))) &&
          matches(
            [
              c.name,
              adapter?.label,
              m.name,
              m.model,
              ...locate(m, c, adapter).owners.map(pluginLabel),
              ...locations(usage?.models[m.id], data, m.id),
            ].join(' '),
          ),
      );
      return { c, adapter, visible, own };
    })
    .filter(
      (x) =>
        x.visible.length ||
        (!x.own.length &&
          locate(undefined, x.c, x.adapter).area === area &&
          x.c.name.toLowerCase().includes(query)),
    );
  const loaded = runtime?.models ?? [];
  return (
    <div className="models-space">
      <div className="page-title page-title-actions">
        <h1>{t(title)}</h1>
        {!plugins && <Button onClick={() => open({ newService: true })}>{t('添加服务')}</Button>}
      </div>
      {plugins ? (
        <p className="muted">{t('专用模型在这里查看，使用方式在对应插件中设置。')}</p>
      ) : (
        <section className="card stack">
          <div className="row wrap default-choice">
            <ModelChoice
              data={{
                ...data,
                profiles: data.profiles.filter((p: any) => areaIds.has(p.id) || p.id === current),
              }}
              value={chosen ?? current}
              label="默认对话模型"
              inherit={false}
              onChange={(v) => {
                pick(v);
                expect(current);
              }}
            />
            <Button
              disabled={!chosen || chosen === current}
              onClick={async () => {
                const result = await act(
                  () => rpc('models.setDefault', { profileId: chosen, expected }),
                  t('已保存'),
                );
                if (result) pick(undefined);
              }}
            >
              {t('保存设置')}
            </Button>
          </div>
          <small>{t('新伙伴默认使用此模型。指定了其他模型的伙伴和任务不受影响。')}</small>
        </section>
      )}
      {plugins && (
        <div className="plugin-model-links">
          {[
            ...new Set<string>(
              (data.inference.tasks ?? [])
                .filter((task: any) => task.scope === 'shared')
                .map((task: any) => task.settingsOwner ?? task.owner)
                .filter(
                  (owner: string) =>
                    owner !== 'core' && data.plugins.some((p: any) => p.id === owner && p.enabled),
                ),
            ),
          ].map((owner) => (
            <Button secondary key={owner} onClick={() => setPage('plugins', owner)}>
              {pluginLabel(owner)} ›
            </Button>
          ))}
          {shared.length > 0 && (
            <button className="text-button" onClick={() => setPage('resources')}>
              {t('查看共用的应用模型')} · {shared.length}
            </button>
          )}
        </div>
      )}
      {editor && (
        <ModelDialog
          title={t(title)}
          dirty={dirty}
          onClose={() => {
            open(undefined);
            mark(false);
            refresh();
          }}
        >
          <BackendServices
            {...editor}
            areaModelIds={areaIds}
            data={data}
            act={act}
            embedded
            focused={!!editor.initialModelId}
            onDirty={mark}
          />
        </ModelDialog>
      )}
      {plugins && runtime && (
        <details className="card resource-runtime">
          <summary>
            {t('本地模型')} · {t('已加载')} {runtime.loaded}
            {usage && usage.disk.bytes > 0 && (
              <>
                {' '}
                · {t('本地权重文件')} {bytes(usage.disk.bytes)}
              </>
            )}
          </summary>
          {loaded.map((row: any) => (
            <p key={row.model}>
              {modelDisplayName({ model: row.model })} · {t(row.busy ? '处理中' : '空闲')}
            </p>
          ))}
          <Button
            secondary
            disabled={!loaded.some((row: any) => !row.busy)}
            onClick={async () => {
              await act(() => rpc('models.release'), t('空闲模型已释放'));
              refresh();
            }}
          >
            {t('释放空闲模型')}
          </Button>
        </details>
      )}
      <div className="row wrap resource-filters">
        <input
          type="search"
          value={search}
          onChange={(e) => filter(e.target.value)}
          aria-label={t('搜索模型、服务或使用位置')}
          placeholder={t('搜索模型、服务或使用位置')}
        />
        <label className="inline-toggle">
          <input type="checkbox" checked={unused} onChange={(e) => onlyUnused(e.target.checked)} />
          {t('仅看未使用')}
        </label>
        <button className="text-button" onClick={refresh}>
          {t('刷新状态')}
        </button>
      </div>
      {error && <p className="warning">{error}</p>}
      <div className="resource-list">
        {(usage || error) &&
          sections.map(({ c, adapter, own, visible }) => {
            const key = usage?.connections.find((row) => row.id === c.id);
            const purpose = (m: any) =>
              m?.generation?.enabled
                ? 'generation'
                : m?.embedding?.enabled
                  ? 'embedding'
                  : m?.transcription?.enabled
                    ? 'transcription'
                    : m?.reranking?.enabled
                      ? 'reranking'
                      : (c.purposes?.[0] ?? 'generation');
            return (
              <section className="card resource-service" key={c.id}>
                <header className="row wrap">
                  <strong>{c.name}</strong>
                  <small>{t(adapter?.label ?? '当前不可用')}</small>
                  {key && adapter?.family === 'api' && (
                    <small>
                      {t(
                        key.managed
                          ? '凭据由环境变量提供'
                          : key.configured
                            ? '已保存凭据'
                            : '未保存凭据',
                      )}
                    </small>
                  )}
                  {adapter && adapter.owner !== 'core' && (
                    <button className="text-button" onClick={() => setPage('plugins', adapter.owner)}>
                      {t('插件设置')}
                    </button>
                  )}
                  {adapter?.family === 'api' && (
                    <button
                      className="text-button"
                      onClick={() => open({ initialConnectionId: c.id, purpose: purpose(visible[0]) })}
                    >
                      {t('编辑服务')}
                    </button>
                  )}
                  {key?.revision && (
                    <button className="text-button" onClick={() => edit(c)}>
                      {t('更新密钥')}
                    </button>
                  )}
                  {!own.length && adapter && (
                    <button className="text-button" onClick={() => remove(c, false)}>
                      {t('删除服务')}
                    </button>
                  )}
                </header>
                {!own.length && <small>{t('尚未使用此连接')}</small>}
                {visible.map((m) => {
                  const refs = usage?.models[m.id];
                  const places = locations(refs, data, m.id);
                  if (current === m.id && !places.includes(t('默认对话模型')))
                    places.unshift(t('默认对话模型'));
                  const profile = data.profiles.find((p: any) => p.id === m.id);
                  const bundled = isBundledEmbedding(m, connections);
                  const where = locate(m, c, adapter);
                  return (
                    <div key={m.id} className="resource-model">
                      <div>
                        {adapter?.family === 'api' ? (
                          <button
                            className="text-button"
                            onClick={() => open({ initialModelId: m.id, purpose: purpose(m) })}
                          >
                            {modelDisplayName(m)}
                          </button>
                        ) : (
                          <strong>{modelDisplayName(m)}</strong>
                        )}
                        <small>
                          {!profile?.available
                            ? t('当前不可用')
                            : adapter?.workerOnly
                              ? t('工作端')
                              : data.inference.kinds
                                  .filter((k: any) => m[k.capability]?.enabled)
                                  .map((k: any) => t(k.label))
                                  .join(' · ')}
                        </small>
                      </div>
                      <div>
                        {usage?.disk.sizes[m.id] && <small>{bytes(usage.disk.sizes[m.id])}</small>}
                        {where.shared && <small>{t('与插件共用')}</small>}
                        {where.owners.map((id) => (
                          <button
                            type="button"
                            className="text-button model-place"
                            key={id}
                            onClick={() => setPage('plugins', id)}
                          >
                            {pluginLabel(id)} ›
                          </button>
                        ))}
                        {!refs ? (
                          t(error ? '引用状态未知' : '正在读取…')
                        ) : !refs.length && current !== m.id ? (
                          t('未使用')
                        ) : places.length > 3 ? (
                          <details>
                            <summary>
                              {places.slice(0, 2).join(' · ')} · {t('查看全部')}
                            </summary>
                            <p>{places.join(' · ')}</p>
                          </details>
                        ) : (
                          places.join(' · ') || t('功能设置')
                        )}
                      </div>
                      {refs && !requiredRefs(refs).length && current !== m.id && !bundled && (
                        <button type="button" className="text-button" onClick={() => remove(m, true)}>
                          {t('删除模型')}
                        </button>
                      )}
                    </div>
                  );
                })}
              </section>
            );
          })}
      </div>
      {!usage && !error && <p className="muted">{t('正在读取…')}</p>}
      {usage && !sections.length && <p className="muted">{t('没有匹配的资源。')}</p>}
      {plugins &&
        !models.some((m) => isBundledEmbedding(m, connections)) &&
        data.inference.adapters.some((a: any) => a.id === 'local-models.onnx') && (
          <Button secondary onClick={() => act(() => rpc('models.restoreBundled'), t('内置模型已就绪'))}>
            {t('恢复内置模型')}
          </Button>
        )}
      {credential && (
        <KeyEditor
          connection={credential}
          cancel={() => edit(undefined)}
          done={() => {
            edit(undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}
