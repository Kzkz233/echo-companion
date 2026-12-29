import { useEffect, useState } from 'react';
import { modelDisplayName } from '../../../packages/contracts/model-services.ts';
import { Button, type useConfirm } from './ui.tsx';
import { ModelDialog } from './model-dialog.tsx';
import { CredentialInput } from './credential-input.tsx';
import { rpc } from './client.ts';
import { useApp } from './workbench-context.ts';
import { t } from './i18n.ts';

type Ref = { id: string; kind: string; label: string };
export type Usage = {
  disk: { bytes: number; sizes: Record<string, number> };
  models: Record<string, Ref[]>;
  connections: { id: string; revision?: string; managed: boolean; configured: boolean }[];
};
export function locations(refs: Ref[] | undefined, data: any, modelId: string) {
  const titles = new Set<string>();
  for (const item of refs ?? []) {
    if (item.kind === 'configuration') {
      if (item.id === 'routes') {
        for (const task of data.inference.tasks.filter(
          (task: any) => data.routes[task.id] === modelId,
        ))
          titles.add(t(task.label));
      } else {
        const plugin = data.plugins.find((p: any) => item.id.startsWith(p.id + '.'));
        titles.add(plugin ? t(plugin.name) : t('功能设置'));
      }
    } else {
      const owner=item.label || t('伙伴');
      if(item.kind==='main') titles.add(owner+' · '+t('主会话模型'));
      else if(item.kind==='worker') titles.add(owner+' · '+t('子任务'));
      else if(item.kind==='conversation') titles.add(t('会话'));
      else if(item.kind==='delegation') titles.add(owner+' · '+t('指定执行器'));
      else if(item.kind==='candidate') titles.add(owner+' · '+t('可选工作端'));
      else titles.add((item.label || t('功能设置')).slice(0,48));
    }
  }
  if (refs?.length && !titles.size) titles.add(t('功能设置'));
  return [...titles];
}

export const requiredRefs = (refs: Ref[]) => refs.filter(r => r.kind !== 'candidate');
export function usageSummary(places: string[]) {
  return [...places.slice(0, 3), ...(places.length > 3 ? [t('另有 {n} 处', {n: places.length-3})] : [])].join('、');
}
export function deletionHint(refs: Ref[], data: any, modelId: string) {
  const blocked = requiredRefs(refs);
  if (!blocked.length) return '';
  const where = usageSummary(locations(blocked, data, modelId));
  const action = blocked.some(r=>r.kind==='delegation') ? t('请先在伙伴的「模型与权限」中更换指定执行器。')
    : blocked.some(r=>r.kind==='worker') ? t('请先完成验收、结束持续任务或核对未完成的执行。')
    : t('请先在对应位置更换模型。');
  return t('正在使用：{where}。',{where}) + action;
}
export async function confirmModelRemoval(model:{id:string;name:string;model:string}, refs:Ref[],
  confirm: ReturnType<typeof useConfirm>) {
  const candidates = refs.filter(r=>r.kind==='candidate');
  const names = [...new Set(candidates.map(r=>r.label || t('伙伴')))];
  const accepted = await confirm({
    title: t('删除此模型配置？'),
    description: <>
      <strong>{modelDisplayName(model)}</strong>
      {model.model && model.model!==modelDisplayName(model) && <span> · {model.model}</span>}
      {names.length>0 && <p>{t('同时从以下伙伴的可选工作端中移除：{names}。',{names:names.join('、')})}</p>}
      <p>{t('保留服务连接、历史消息和任务结果。旧任务如需继续，请选择其他模型重新委派。')}</p>
    </>,
    danger:true,confirmLabel:t('删除模型')
  });
  return accepted ? {id:model.id,removeFrom:candidates.map(r=>r.id)} : undefined;
}

export function KeyEditor({
  connection,
  done,
  cancel,
}: {
  connection: any;
  done: () => void;
  cancel: () => void;
}) {
  const { data, refresh } = useApp();
  const [usage, setUsage] = useState<Usage>(),
    [value, change] = useState(''),
    [error, warn] = useState('');
  const [busy, working] = useState(false);
  useEffect(() => {
    let live = true;
    rpc('inference.usage')
      .then((u) => {
        if (live) setUsage(u);
      })
      .catch((e) => {
        if (live) warn(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const status = usage?.connections.find((c) => c.id === connection.id);
  const models = data.inference.models.filter((m: any) => m.connectionId === connection.id);
  return (
    <ModelDialog title={t('更新共享凭据')} dirty={!!value} busy={busy} onClose={cancel}>
      <div className="model-info">
        <strong>{connection.name}</strong>
        <code>{connection.config.endpoint}</code>
        <p>{t('此连接下的所有模型将使用新密钥。')}</p>
        <ul>
          {models.map((m: any) => (
            <li key={m.id}>
              {modelDisplayName(m)}
              <small> {locations(usage?.models[m.id], data, m.id).join(' · ')}</small>
            </li>
          ))}
        </ul>
        {status?.managed ? (
          <p>{t('凭据由环境变量提供')}</p>
        ) : (
          <CredentialInput label="API Key" value={value} onChange={change} />
        )}
        {error && (
          <p role="alert" className="warning">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button secondary disabled={busy} onClick={cancel}>
            {t('取消')}
          </Button>
          <Button
            disabled={!status?.revision || !value.trim() || busy}
            onClick={async () => {
              working(true);
              try {
                await rpc('connections.rotateKey', {
                  id: connection.id,
                  revision: status?.revision,
                  secret: value,
                });
                change('');
                await refresh();
                done();
              } catch (e) {
                warn((e as Error).message);
              } finally {
                working(false);
              }
            }}
          >
            {t('确认更新密钥')}
          </Button>
        </div>
      </div>
    </ModelDialog>
  );
}
