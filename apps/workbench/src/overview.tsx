import { lazy, useEffect, useState } from 'react';
import { useApp } from './workbench-context.ts';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button, useConfirm } from './ui.tsx';
import { ModelDialog } from './model-dialog.tsx';
import { modelDisplayName } from '../../../packages/contracts/model-services.ts';
import './overview.css';
export { Overview } from './home.tsx';
const BackendServices = lazy(() => import('./backends-view.tsx'));

import { confirmLaunch, LaunchControl } from './launch-control.tsx';
export function WorkerSettings() {
  const { data, act,openSettings } = useApp();
  const [owner, select] = useState(() => sessionStorage.getItem('echo.worker'));
  // A lazy editor can suspend the first render. Consume its deep link only after mount.
  useEffect(() => {sessionStorage.removeItem('echo.worker')}, []);
  const [dirty, mark] = useState(false);
  const [editing, edit] = useState<string>();
  const confirm = useConfirm();
  const hosts = data.inference.adapters.filter((a: any) => a.workerOnly);
  const choices = data.plugins.filter(
    (p: any) => p.id.startsWith('worker-') || hosts.some((a: any) => a.owner === p.id),
  );
  const active = choices.find((p: any) => p.id === owner && p.enabled);
  async function connect(adapter: any, preset: any) {
    await act(async()=>{
      const id=crypto.randomUUID();
      const connection={id,name:preset.name,adapterId:adapter.id,deployment:'harness',
        config:{command:preset.command,args:preset.args,cwd:''}};
      const launch=await confirmLaunch(connection,confirm);
      if(!launch)return;
      await rpc('connections.save',{...connection,launch});
      try {
        await rpc('profiles.save', {
          id: crypto.randomUUID(),
          connectionId: id,
          name: preset.name,
          model: 'default',
          generation: { enabled: true, inputs: ['text'] },
        });
      } catch (e) {
        await rpc('connections.delete', { id }).catch(() => {});
        throw e;
      }
    }, '');
  }
  return (
    <div className="worker-hub models-space">
      <div className="page-title">
        <h1>{t('工作端')}</h1>
      </div>
      <p className="muted">
        {t('任务可使用伙伴的对话模型，也可以交给外部工作端。')} <button className="text-button" onClick={()=>openSettings('resources')}>{t('应用模型')}</button>
      </p>
      <div className="worker-directory">
        {choices.map((p: any) => {
          const adapters = hosts.filter((a: any) => a.owner === p.id);
          const connections = data.connections.filter(
            (c: any) =>
              adapters.some((a: any) => a.id === c.adapterId) || c.adapterId === p.id + '.provider',
          );
          const profiles = data.inference.models.filter((m: any) =>
            connections.some((c: any) => c.id === m.connectionId),
          );
          const available = adapters.flatMap((adapter: any) =>
            (adapter.launchPresets ?? [])
              .filter(
                (s: any) =>
                  !connections.some(
                    (c: any) => c.config.command === s.command && c.config.args?.[0] === s.args[0],
                  ),
              )
              .map((preset: any) => ({ adapter, preset })),
          );
          return (
            <section className="worker-directory-row" key={p.id}>
              <div className="worker-directory-main">
                <div>
                  <h2>{t(p.name)}</h2>
                  <small>
                    {!p.enabled
                      ? t('未启用')
                      : profiles.length
                        ? t('已配置 {n} 个模型', { n: profiles.length })
                        : t('尚未配置模型')}
                  </small>
                </div>
                {p.enabled && !connections.length && available.length===1 ? <Button onClick={()=>connect(available[0].adapter,available[0].preset)}>{t('接入工作端')}</Button>:p.enabled ? (
                  <Button secondary onClick={() => select(p.id)}>
                    {t(available.length&&!connections.length?'手动设置':'配置工作端')}
                  </Button>
                ) : (
                  <Button
                    secondary
                    onClick={() =>
                      act(() => rpc('plugins.enable', { id: p.id, enabled: true }), t('已启用'))
                    }
                  >
                    {t('启用')}
                  </Button>
                )}
              </div>
              {p.enabled &&
                connections.map((c: any) => (
                  <div className="worker-directory-detail" key={c.id}>
                    <strong>{c.name}</strong>
                    {profiles
                      .filter((m: any) => m.connectionId === c.id)
                      .map((m: any) => (
                        <button
                          key={m.id}
                          className="text-button"
                          onClick={() => {
                            edit(m.id);
                            select(p.id);
                          }}
                        >
                          {m.name !== c.name &&
                            modelDisplayName(m) !== m.model &&
                            modelDisplayName(m) + ' · '}
                          {!m.model || m.model === 'default' ? t('工作端默认模型') : m.model}
                          {' · '}
                          {t('更换模型')}
                        </button>
                      ))}
                    {!profiles.some((m: any) => m.connectionId === c.id) && (
                      <span>{t('尚未配置模型')}</span>
                    )}
                    <LaunchControl key={JSON.stringify([c.id, c.config])} connection={c} />
                  </div>
                ))}
              {p.enabled && available.map(({ adapter, preset }: any) => (
                <div className="worker-directory-detail" key={preset.command}>
                  <span>
                    {t('本机已安装')} · {preset.name}
                  </span>
                  {!connections.length&&available.length===1?<button className="text-button" onClick={()=>select(p.id)}>{t('手动设置')}</button>:<Button secondary onClick={() => connect(adapter, preset)}>
                    {t('接入工作端')}
                  </Button>}
                </div>
              ))}
            </section>
          );
        })}
      </div>
      {active && (
        <ModelDialog
          title={t(active.name)}
          dirty={dirty}
          onClose={() => {
            select(null);
            edit(undefined);
            mark(false);
          }}
        >
          <BackendServices
            data={data}
            act={act}
            owner={active.id}
            initialModelId={editing}
            embedded
            onDirty={mark}
            onDeleted={() => {
              select(null);
              edit(undefined);
              mark(false);
            }}
          />
        </ModelDialog>
      )}
    </div>
  );
}
