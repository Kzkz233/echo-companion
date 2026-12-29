import { useEffect, useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button, useConfirm } from './ui.tsx';

type Client = {
  id: string;
  name: string;
  enabled: boolean;
  scopes: string[];
  worker: boolean;
  last?: { at: string };
};
type Scope = { id: string; label: string; write?: boolean };
type Catalog = { clients: Client[]; scopes: Scope[] };

export function AppAccess() {
  const [data, setData] = useState<Catalog>();
  const [draft, edit] = useState<Client>();
  const [key, reveal] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  async function reload() {
    setData(await rpc<Catalog>('cliAccess.list', {}));
  }
  useEffect(() => {
    void reload().catch((e) => fail(e.message));
  }, []);
  const description = (list: string[]) =>
    [
      t('版本信息'),
      ...(data?.scopes.filter((s) => list.includes(s.id)).map((s) => t(s.label)) ?? []),
    ].join(' · ');
  async function submit(client: Client, revoke = false) {
    const scopes = client.scopes.filter((id) => data?.scopes.some((s) => s.id === id));
    if (
      revoke &&
      !(await confirm({
        title: t('撤销访问'),
        description: client.name + ' · ' + t('立即停用该应用的访问凭据。'),
        danger: true,
      }))
    )
      return;
    if (
      !revoke &&
      (scopes.length > 0 || !client.id) &&
      !(await confirm({ title: t('确认授权'), description: client.name + ' · ' + description(scopes) }))
    )
      return;
    setBusy(true);
    fail('');
    try {
      const value = revoke
        ? { id: client.id }
        : { id: client.id || undefined, name: client.name.trim(), enabled: true, scopes };
      const result = await rpc<{ key?: string }>(revoke ? 'cliAccess.revoke' : 'cliAccess.save', value);
      if (result.key) reveal(result.key);
      edit(undefined);
      await reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <header className="page-heading">
        <h1>{t('应用访问')}</h1>
        <Button
          disabled={!data || !!draft || !!key || busy}
          onClick={() => edit({ id: '', name: '', worker: false, enabled: true, scopes: [] })}
        >
          {t('添加应用')}
        </Button>
      </header>
      <p className="muted">
        {t('工作端首次运行后会出现在这里，默认只能查询版本。终端操作由工作端的沙箱和审批控制。')}
      </p>
      {error && <p role="alert">{error}</p>}
      {key && (
        <section className="card stack">
          <strong>{t('密钥只显示一次')}</strong>
          <p>{t('将密钥保存到该应用的 ECHO_CLI_KEY 环境变量。请勿放入命令行、聊天或公共配置。')}</p>
          <input aria-label={t('应用密钥')} value={key} readOnly onFocus={(e) => e.target.select()} />
          <div className="row">
            <Button onClick={() => reveal('')}>{t('已保存密钥')}</Button>
          </div>
        </section>
      )}
      {draft && (
        <section className="card stack">
          <label className="field">
            <span>{t('应用名称')}</span>
            <input
              autoFocus
              maxLength={80}
              value={draft.name}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <p className="muted">{t('只勾选需要的功能。访问范围适用于本机对应类型的全部资料。')}</p>
          <div className="form-grid">
            {data?.scopes.map((scope) => (
              <label key={scope.id} className="inline-toggle">
                <input
                  type="checkbox"
                  checked={draft.scopes.includes(scope.id)}
                  onChange={(e) =>
                    edit({
                      ...draft,
                      scopes: e.target.checked
                        ? [...draft.scopes, scope.id]
                        : draft.scopes.filter((k) => k !== scope.id),
                    })
                  }
                />
                {t(scope.label)}
                {scope.write && <small>{t('可写')}</small>}
              </label>
            ))}
          </div>
          <div className="row">
            <Button disabled={busy || !draft.name.trim()} onClick={() => submit(draft)}>
              {draft.id ? t('保存授权') : t('生成密钥')}
            </Button>
            <Button secondary disabled={busy} onClick={() => edit(undefined)}>
              {t('取消')}
            </Button>
          </div>
        </section>
      )}
      {data && !draft && !key && (
        <section className="card stack">
          {!data.clients.length && <p>{t('暂无已连接的应用')}</p>}
          {data.clients.map((client) => (
            <div className="role-tool-grant" key={client.id}>
              <span>
                <strong>{client.name}</strong> · {client.worker ? t('工作端') : t('外部应用')}
                <small>{client.enabled ? description(client.scopes) : t('已撤销')}</small>
                {client.last && (
                  <small>
                    {t('上次访问')} · {new Date(client.last.at).toLocaleString()}
                  </small>
                )}
              </span>
              <Button secondary disabled={busy} onClick={() => edit(client)}>
                {client.enabled ? t('编辑') : t('重新授权')}
              </Button>
              {client.enabled && (
                <Button secondary disabled={busy} onClick={() => submit(client, true)}>
                  {t('撤销访问')}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
