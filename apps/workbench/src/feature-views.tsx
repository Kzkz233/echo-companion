import {useApp} from './workbench-context.ts';
import {liveDecision, type DecisionQueue} from './decision-queue.ts';
import {ConversationInteractions} from './host-interactions.tsx';
import {AppTime} from './message-time.tsx';
import { clockValue, dailyTimeCodec, followAppTimezone } from '../../../packages/contracts/daily-time.ts';
import { TaskField } from './automation-view.tsx';
import { CredentialInput } from './credential-input.tsx';
import { statusText } from './i18n.ts';
import { t } from './i18n.ts';
import { useState, useEffect } from 'react';
import { rpc } from './client.ts';
import { Button, Icon, EmptyState, PathInput, useConfirm } from './ui.tsx';
import { MailView } from './mail-view.tsx';
const titles: Record<string, string> = {
  files: '文件管理',
  assets: '图片与表情素材',
  agenda: '日历与提醒',
  mail: '邮箱工作台',
  scheduler: '任务调度',
  backup: '备份与恢复',
  notifications: '通知',
  approvals: '待处理',
  'approval-history':'处理记录',
  channels: '会话通道',
  'channel-connections': '消息渠道连接',
};
function Input({ label, value, onChange, type = 'text', path = false, directory = false }: any) {
  return (
    <label className="field">
      <span>{t(label)}</span>
      {path ? (
        <PathInput label={label} value={value} onChange={onChange} directory={directory} />
      ) : type === 'textarea' ? (
        <textarea value={value ?? ''} onChange={(e) => onChange(e.target.value)} rows={4} />
      ) : (
        <input type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}
export function FeaturePage(props: any) {
  return props.page === 'mail' ? <MailView {...props} /> : <UtilityPage {...props} />;
}
function UtilityPage({ page, data, act, personaId, setPage, focusDecision, embedded = false }: any) {
  const confirmAction = useConfirm();
  const isHistory=page==='approval-history', decisions=page==='approvals'||isHistory;
  const inbox=decisions||page==='notifications';
  const [offset,move]=useState(0);
  const queue: DecisionQueue = useApp().decisions;
  const conversations = page === 'approvals' ? data.conversations.filter((c:any) =>
    queue.requests.some(row => 'conversationId' in row.target && row.target.conversationId === c.id)) : [];
  const canDecide=data.plugins.some((p:any)=>p.id==='approvals'&&p.enabled);
  const [loadedRows, setRows] = useState<any>([]),
    [form, setForm] = useState<any>(page === 'channel-connections' ? { qqAppId: data.pluginSettings.qq?.appId ?? '' } : {}),
    [selected, setSelected] = useState<any>(),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  const rows = page === 'approvals'
    ? { items: queue.approvals.slice(offset,offset+25), total: queue.approvals.length } : loadedRows;
  useEffect(() => {
    if(page==='approvals' && offset>0 && offset>=queue.approvals.length) move(0);
  }, [page, offset, queue.approvals.length]);
  useEffect(() => { if (page === 'channels') { setForm({}); setSelected(undefined); } }, [page, personaId]);
  useEffect(()=>{
    const id=focusDecision?.approvalId;
    if(!id||page!=='approvals')return;
    let alive=true;
    void rpc('approvals.get',{id}).then(result=>{if(alive)setSelected(result)}).catch(e=>{if(alive)setMessage(e.message)});
    return ()=>{alive=false};
  },[focusDecision?.approvalId,page]);
  const set = (key: string, value: any) => setForm((f: any) => ({ ...f, [key]: value }));
  const roleConversations = personaId
    ? data.conversations.filter((c: any) => c.personaId === personaId && c.kind === 'main')
    : data.conversations;
  const targetConversation =
    form.conversationId ?? (personaId ? roleConversations[0]?.id : undefined);
  const load = async () => {
    const method =
      page === 'backup'
        ? 'backup.status'
        : page === 'channel-connections'
          ? 'channels.list'
          : page + '.list';
    const result = decisions
      ? isHistory && canDecide ? await rpc('approvals.list',{bucket:'history',offset,limit:25}):{items:[],total:0}
      : await rpc(method, {});
    if(page==='notifications')result.items?.sort((a:any,b:any)=>b.createdAt.localeCompare(a.createdAt));
    if (page === 'channels' && personaId) {
      result.bindings = result.bindings.filter((b: any) => roleConversations.some((c: any) => c.id === b.conversationId));
      result.deliveries = result.deliveries.filter((delivery: any) => roleConversations.some((c: any) => c.id === delivery.conversationId));
    }
    setRows(result);
    setLoaded(true);
  };
  useEffect(() => {
    void load().catch((e) => setMessage(e.message));
    const cb = (e: any) => {
      if (
        e.detail.type === 'connection.ready' ||
        e.detail.type === page + '.updated' ||
        (decisions && e.detail.type==='approvals.updated') ||
        e.detail.type === 'notification.created' ||
        (['channels', 'channel-connections'].includes(page) &&
          ['qq.updated', 'channels.updated'].includes(e.detail.type))
      )
        void load().catch(() => {});
      if(decisions&&e.detail.type==='approvals.updated'){
        const id=e.detail.data?.id;
        if(id)void rpc('approvals.get',{id}).then(row=>setSelected((prev:any)=>prev?.id===id?row:prev)).catch(()=>{});
      }
    };
    window.addEventListener('echo-event', cb);
    return () => window.removeEventListener('echo-event', cb);
  }, [page, personaId,offset,canDecide]);
  const run = async (fn: () => Promise<any>) => {
    setBusy(true);
    try {
      await act(async () => {
        const result = await fn();
        await load();
        return result;
      });
    } finally {
      setBusy(false);
    }
  };
  const text = (key: string, label: string, type = 'text') => (
    <Input
      key={key}
      label={label}
      path={['path', 'directory', 'target'].includes(key)}
      directory={['path', 'directory', 'target'].includes(key)}
      value={form[key]}
      type={type}
      onChange={(v: string) => set(key, v)}
    />
  );
  return (
    <div className={'feature-page feature-' + page}>
      {!embedded && <div className="page-title"><h1>{t(titles[page])}</h1></div>}
      <div className="row toolbar">
        {!embedded && <Button secondary disabled={busy} onClick={() => run(load)}>
          <Icon name="review" size={15} />
          {t('刷新')}{' '}
        </Button>}
        {message && <span role="status">{message}</span>}
      </div>
      {!selected && conversations.sort((a:any,b:any)=>Number(b.id===focusDecision?.conversationId)-Number(a.id===focusDecision?.conversationId)).map((c:any)=><section className="inbox-question" key={c.id}>
        <h2>{[...new Set([data.personas.find((p:any)=>p.id===c.personaId)?.name, c.title].filter(Boolean))].join(' · ')}</h2>
        <ConversationInteractions id={c.id} act={act} focusId={focusDecision?.interactionId}/>
      </section>)}
      <div className={inbox?'inbox-layout':'two-column'}>
        {!inbox && (
          <div className="card feature-form">
            {['channels', 'channel-connections'].includes(page) && (
              <>
                {page === 'channel-connections' && (
                  <>
                    <h2>{t('QQ connection')}</h2>
                    {text('qqAppId', t('QQ App ID'))}
                    <CredentialInput label="QQ App Secret" reference={data.pluginSettings.qq?.secretRef ?? ''} value={form.qqSecret ?? ''} onChange={(value: string) => set('qqSecret', value)} />
                    <Button
                      disabled={busy || !data.plugins.some((p: any) => p.id === 'qq' && p.enabled)}
                      onClick={() =>
                        run(async () => {
                          const secretRef = data.pluginSettings.qq?.secretRef || 'qq-bot-secret';
                          if (form.qqSecret) await rpc('credentials.save', { reference: secretRef, secret: form.qqSecret });
                          await rpc('settings.save', {
                            pluginId: 'qq',
                            value: {
                              ...data.pluginSettings.qq,
                              appId: form.qqAppId,
                              secretRef,
                              enabled: true,
                            },
                          });
                          set('qqSecret', '');
                        })
                      }
                    >
                      {' '}
                      {t('Connect QQ')}{' '}
                    </Button>
                  </>
                )}
                {page === 'channels' && (
                  <>
                    <details className="setup-capability" key={form.id || 'new'} open={form.id ? true : undefined}><summary>{t(form.id ? '编辑通道绑定' : '添加通道绑定')}</summary>
                    <Button secondary onClick={() => setPage('plugins', 'qq')}>
                      {t('管理消息渠道连接')}
                    </Button>
                    <label className="field">
                      <span>{t('通道类型')}</span>
                      <select
                        value={form.adapter ?? ''}
                        onChange={(e) => setForm({...form,adapter:e.target.value,peer:'',alias:''})}
                      >
                        <option value="">{t('Choose an adapter')}</option>
                        {form.adapter && !rows.adapters?.some((a: any) => a.id === form.adapter && a.state === 'active') &&
                          <option value={form.adapter} disabled>{form.adapter}</option>}
                        {rows.adapters
                          ?.filter((a: any) => a.state === 'active')
                          .map((a: any) => (
                            <option key={a.id} value={a.id}>
                              {t(a.label)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('联系人备注')}</span>
                      <input value={form.alias??''} maxLength={48} placeholder={t('选填，例如：我的手机')} onChange={e=>set('alias',e.target.value)}/>
                    </label>
                    <details open={!form.id||undefined} className="contact-identity">
                      <summary>{t('联系人标识')}</summary>
                      <Input label={t('External contact (QQ: c2c:openid or group:openid)')} value={form.peer}
                        onChange={(peer:string)=>setForm({...form,peer,alias:form.id?'':form.alias})}/>
                    </details>
                    <label className="field">
                      <span>{t('目标会话')}</span>
                      <select
                        aria-label={t('目标会话')}
                        value={targetConversation ?? ''}
                        disabled={Boolean(personaId)}
                        onChange={(e) => set('conversationId', e.target.value)}
                      >
                        <option value="">{t('Choose a conversation')}</option>
                        {roleConversations.map((c: any) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="muted">{t('自动化消息的输出位置在各任务中设置。')}</p>
                    <Button
                      disabled={busy || !form.adapter || !form.peer || !targetConversation}
                      onClick={() =>
                        run(async () => {
                          await rpc('channels.bind', {
                            id: form.id,
                            adapter: form.adapter,
                            peer: form.peer,
                            alias: form.alias??'',
                            conversationId: targetConversation,
                            enabled: form.enabled??true,
                          });
                          setForm({});
                        })
                      }
                    >
                      {' '}
                      {t('Save binding')}{' '}
                    </Button>
                    </details>
                    <h3>{t('Discovered peers')}</h3>
                    {rows.peers?.map((p: any) => (
                      <button
                        className="document-row"
                        key={p.adapter + p.peer}
                        onClick={(e) => { const details = e.currentTarget.parentElement?.querySelector('details'); if (details) details.open = true; setForm({adapter:p.adapter,peer:p.peer,conversationId:targetConversation}); }}
                      >
                        <span title={p.peer}>{t(p.displayName)}</span>
                      </button>
                    ))}
                    <p className="muted">
                      {' '}
                      {t(
                        '绑定后，伙伴可以在对应的聊天里回复。主动消息的接收位置由各任务指定。',
                      )}{' '}
                    </p>
                  </>
                )}
              </>
            )}
            {page === 'scheduler' && (
              <>
                <h2>{t('Scheduled task')}</h2>
                {text('name', t('Name'))}
                <label className="field">
                  <span>{t('Task handler')}</span>
                  <select
                    value={form.provider ?? ''}
                    onChange={(e) => set('provider', e.target.value)}
                  >
                    <option value="">{t('Select…')}</option>
                    {rows.providers
                      ?.filter((p: any) => p.state === 'active')
                      .map((p: any) => (
                        <option key={p.id} value={p.id}>
                          {t(p.label)}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="field">
                  <span>{t('Schedule')}</span>
                  <select
                    value={form.mode ?? 'interval'}
                    onChange={(e) => set('mode', e.target.value)}
                  >
                    <option value="interval">{t('Interval')}</option>
                    <option value="daily">{t('Daily')}</option>
                  </select>
                </label>
                {form.mode === 'daily' ? (
                  <>
                    <TaskField field={{key:'dailyTime', label:'每日执行时间', kind:'time'}}
                      draft={{type:'scheduler.timed', id:form.id ?? '', settings:{ ...form, dailyTime:form.dailyTime ?? clockValue(form) ?? '07:00' }}} onChange={set}/>
                    <details><summary>{t('高级任务设置')}</summary>
                      <TaskField field={{key:'timezone', label:'时区', kind:'timezone'}}
                        draft={{type:'scheduler.timed', id:form.id ?? '', settings:form}} onChange={set}/>
                    </details>
                  </>
                ) : (
                  text('minutes', t('Interval minutes'), 'number')
                )}
                {text('argumentKey', t('Argument name (e.g. accountId or id)'))}
                {text('argumentValue', t('Argument value'))}
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    checked={form.enabled === true}
                    onChange={(e) => set('enabled', e.target.checked)}
                  />{' '}
                  {t('Enable automatic execution')}{' '}
                </label>
                <Button
                  onClick={() =>
                    run(() =>
                      rpc('scheduler.save', {
                        id: form.id ?? crypto.randomUUID(),
                        name: form.name,
                        provider: form.provider,
                        input: {
                          ...(form.originalInput ?? {}),
                          ...(form.argumentKey ? { [form.argumentKey]: form.argumentValue } : {}),
                        },
                        enabled: form.enabled ?? false,
                        mode: form.mode ?? 'interval',
                        minutes: Number(form.minutes) || 60,
                        ...dailyTimeCodec.changes({dailyTime:form.dailyTime ?? clockValue(form) ?? '07:00'}),
                        timezone: form.timezone || followAppTimezone,
                        missedPolicy: form.missedPolicy, validMinutes: form.validMinutes,
                      }),
                    )
                  }
                >
                  {' '}
                  {t('Save task')}{' '}
                </Button>
              </>
            )}
            {page === 'backup' && (
              <>
                <h2>{t('Create a complete backup')}</h2>
                <p className="muted">{t('备份包含伙伴、会话和受管资料。换机时请重新配置凭据，外部文件需单独迁移。')}</p>
                <p>{t('当前数据目录')} · <code>{rows.dataRoot}</code></p>
                {rows.migration?.state==='pending'?<div className="stack"><p>{t('重启后切换至')} · {rows.migration.destination}</p>
                <Button secondary onClick={()=>run(()=>rpc('storage.cancel'))}>{t('取消迁移')}</Button></div>
                :rows.verified&&<Button secondary onClick={async()=>{
                  if(await confirmAction({title:t('下次启动使用此副本？'),description:<>{rows.verified}<p>{t('保留原目录。请核对服务凭据和工作端，避免两台设备重复执行任务。')}</p></>}))
                    await run(()=>rpc('backup.useRestored',{destination:rows.verified,confirmed:true}));
                }}>{t('下次启动使用恢复的副本')}</Button>}
                {rows.last?.at&&<p>{t('最近成功备份')} · <AppTime at={rows.last.at}/> · {(rows.last.bytes/1024**3).toFixed(2)} GiB</p>}
                {rows.failure&&<p role="alert" className="warning">{rows.failure}</p>}
                <label className="inline-toggle"><input type="checkbox" checked={form.packed??data.pluginSettings.backup?.packed??false} onChange={e=>set('packed',e.target.checked)}/>{t('打包为 ZIP，适合网盘同步')}</label>
                <PathInput directory label={t('备份目录')} value={form.backupDir ?? data.pluginSettings.backup?.directory ?? ''}
                  onChange={(value: string) => set('backupDir', value)} />
                <Button
                  disabled={busy || rows.busy || !(form.backupDir ?? data.pluginSettings.backup?.directory)?.trim()}
                  onClick={() =>
                    run(async () => {
                      if (form.packed!==undefined||form.backupDir !== undefined && form.backupDir !== data.pluginSettings.backup?.directory)
                        await rpc('settings.save', { pluginId: 'backup', value: { ...data.pluginSettings.backup, directory: form.backupDir??data.pluginSettings.backup?.directory, packed:form.packed??data.pluginSettings.backup?.packed } });
                      const r = await rpc('backup.run');
                      setMessage(t('备份完成')+' · '+r.directory);
                    })
                  }
                >
                  {' '}
                  {t('Back up now')}{' '}
                </Button>
                <details className="setup-capability"><summary>{t('校验、恢复与换机迁移')}</summary>
                {text('directory', t('Backup directory to verify'))}
                <Button
                  onClick={() =>
                    run(async () => {
                      const r = await rpc('backup.inspect', { directory: form.directory });
                      setMessage(t(r.valid ? '校验通过' : '校验失败'));
                    })
                  }
                >
                  {' '}
                  {t('Verify')}{' '}
                </Button>
                {text('target', t('New empty data directory'))}
                <label><input type="checkbox" checked={Boolean(form.migrate)} onChange={e=>set('migrate',e.target.checked)} /> {t('迁移到另一台设备，保留任务设置和已安装扩展')}</label>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirmAction({
                        title: t('恢复到新目录？'),
                        description: form.migrate ? t('首次启动迁入库前，请先停止旧设备的自动化。迁入的扩展需手动启用，凭据需重新配置。') : t(
                          '只会写入指定的新空目录，不覆盖现有数据。恢复后自动功能保持关闭。',
                        ),
                        confirmLabel: t('开始恢复'),
                      })
                    )
                      run(async () => {
                        const r = await rpc('backup.restore', {
                          directory: form.directory,
                          target: form.target,
                          confirmed: true,
                          migrate:Boolean(form.migrate),
                        });
                        setMessage(t('已恢复至新目录，当前数据未切换。')+' '+r.directory);
                      });
                  }}
                >
                  {' '}
                  {t('Restore to new directory')}{' '}
                </Button></details>
              </>
            )}
          </div>
        )}
        <div className="card feature-list">
          {page === 'channel-connections' && (
            <>
              <h2>{t('可用消息渠道')}</h2>
              {rows.adapters?.map((adapter: any) => (
                <p key={adapter.id}>
                  {t(adapter.label)} · {statusText(adapter.state)}
                </p>
              ))}
            </>
          )}
          {!loaded && (
            <div className="chat-loading">
              <span className="spinner" />
              {t('正在读取')}
            </div>
          )}
          {loaded &&
            ((Array.isArray(rows) && !rows.length) ||
              (decisions && !rows.items?.length && !conversations.length && !selected) ||
              (page === 'notifications' && !rows.items?.length) ||
              (page === 'scheduler' && !rows.jobs?.length) ||
              (page === 'backup' && !rows.last)) && (
              <EmptyState title={page === 'approvals' ? t('暂无待处理事项') : page === 'notifications' ? t('暂无新通知') : t('还没有记录')} icon={page} />
            )}

          {page === 'channels' && (
            <>
              <h2>{t('Bindings')}</h2>
              {rows.bindings?.map((b: any) => (
                <section key={b.id}>
                  <b>
                    {t(b.displayName)}
                  </b>
                  <p>
                    {data.conversations.find((c: any) => c.id === b.conversationId)?.title ??
                      b.conversationId}{' '}
                    · {b.enabled ? t('enabled') : t('disabled')}
                  </p>
                  <button onClick={() => {setForm(b);requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('.feature-channels input[maxlength="48"]')?.focus())}}>{t('Edit')}</button>
                  <button
                    className="text-button danger"
                    onClick={async () => {
                      if (
                        await confirmAction({
                          title: t('解除此通道绑定？'),
                          description: t(
                            '保留 Echo 会话和历史回执。解除后，这个入口不再自动调用该会话。',
                          ),
                          confirmLabel: t('解除绑定'),
                          danger: true,
                        })
                      )
                        return run(() => rpc('channels.unbind', { id: b.id, confirmed: true }));
                    }}
                  >
                    {t('解除绑定')}
                  </button>
                  <button
                    onClick={() => run(() => rpc('channels.bind', { ...b, enabled: !b.enabled }))}
                  >
                    {b.enabled ? t('Disable') : t('Enable')}
                  </button>
                </section>
              ))}
              <details className="setup-capability"><summary>{t('Delivery receipts')}</summary>
              {rows.deliveries?.map((d: any) => (
                <section key={d.id}>
                  <p>
                    {t(rows.adapters?.find((a:any)=>a.id===d.adapter)?.label??d.adapter)} · {statusText(d.state)}
                  </p>
                  <details><summary>{t('技术回执')}</summary><small>{d.id}</small></details>
                  <div className="row">
                    <Button
                      disabled={busy}
                      onClick={() =>
                        run(async () => setSelected(await rpc('channels.inspect', { id: d.id })))
                      }
                    >
                      {' '}
                      {t('Inspect')}{' '}
                    </Button>
                    {d.state === 'failed' && (
                      <Button
                        disabled={busy}
                        onClick={async () => {
                          if (
                            await confirmAction({
                              title: t('补发失败的部分？'),
                              description: t('只重试明确失败的部分，已确认成功的内容会保留。'),
                              confirmLabel: t('补发'),
                            })
                          )
                            run(() => rpc('channels.retry', { id: d.id, confirmed: true }));
                        }}
                      >
                        {' '}
                        {t('Retry failed portion')}{' '}
                      </Button>
                    )}
                  </div>
                </section>
              ))}
              {selected && (
                <details>
                  <summary>{t('技术回执')}</summary>
                  <pre>{JSON.stringify(selected.receipt ?? selected, null, 2)}</pre>
                </details>
              )}</details>
            </>
          )}
          {decisions && (
            <>
              {(rows.total>25||offset>0)&&<div className="row">
                <Button secondary disabled={!offset} onClick={()=>{setSelected(undefined);move(Math.max(0,offset-25))}}>{t('上一页')}</Button>
                <span>{Math.floor(offset/25)+1} / {Math.max(1,Math.ceil(rows.total/25))}</span>
                <Button secondary disabled={offset+25>=rows.total} onClick={()=>{setSelected(undefined);move(offset+25)}}>{t('下一页')}</Button>
              </div>}
              {!selected&&rows.items?.map((r: any) => (
                <button
                  key={r.id}
                  className="document-row"
                  onClick={() =>
                    run(async () => setSelected(await rpc('approvals.get', { id: r.id })))
                  }
                >
                  <b>{r.personaId ? (data.personas.find((p:any)=>p.id===r.personaId)?.name??'Echo')+' · ' : ''}{t(r.title)}</b>
                  <small>
                    {isHistory ? (r.state==='pending'?t('已过期'):statusText(r.state)) : t(r.state==='unknown'?'核对结果':'查看并决定')} · <AppTime at={r.createdAt}/>
                  </small>
                </button>
              ))}
              {selected && (
                <article>
                  <button className="text-button" onClick={()=>setSelected(undefined)}>{t('返回列表')}</button>
                  <h3>{t(selected.title)}</h3>
                  <p>
                    {selected.state==='pending'&&!liveDecision(selected,Date.now())?t('已过期'):statusText(selected.state)} · <AppTime at={selected.createdAt}/>
                  </p>
                  {selected.details?.map((d: any, i: number) => (
                    <section key={i}>
                      <b>{t(d.label)}</b>
                      <pre>
                        {d.label === 'Operation'
                          ? t(
                              (
                                {
                                  read: '标为已读',
                                  unread: '标为未读',
                                  move: '移动',
                                  archive: '归档邮件',
                                  trash: '移至废纸篓',
                                } as any
                              )[d.value] ?? d.value,
                            )
                          : d.value}
                      </pre>
                    </section>
                  ))}
                  {selected.receipt?.items && (
                    <section className="approval-results">
                      <h3>{t('逐项执行结果')}</h3>
                      {selected.receipt.items.map((r: any, n: number) => (
                        <div className="approval-result" key={n} data-receipt-state={r.state}>
                          <b>
                            {selected.frozen?.items?.find((i: any) => i.row.id === r.id)?.row
                              .subject ?? t('邮件')}
                          </b>
                          <span className="state-pill">{statusText(r.state)}</span>
                          {r.message && <p className="warning">{t(r.message)}</p>}
                        </div>
                      ))}
                    </section>
                  )}
                  {selected.error && <p className="warning">{selected.error}</p>}
                  {!selected.error && typeof selected.receipt?.reason === 'string' && (
                    <p className="warning">{t(selected.receipt.reason)}</p>
                  )}
                  {!isHistory&&selected.state === 'pending' && Date.parse(selected.expiresAt)>Date.now() && (
                    <div className="row">
                      <Button
                        disabled={busy}
                        onClick={async () => {
                          if (
                            await confirmAction({
                              title: t('批准这项操作？'),
                              description: t('将执行已核对的内容，请确认目标和具体操作。'),
                              confirmLabel: t('批准执行'),
                            })
                          )
                            run(async () =>
                              setSelected(
                                await rpc('approvals.decide', {
                                  id: selected.id,
                                  revision: selected.revision,
                                  decision: 'approve',
                                  confirmed: true,
                                }),
                              ),
                            );
                        }}
                      >
                        {' '}
                        {t('Approve')}{' '}
                      </Button>
                      <Button secondary
                        disabled={busy}
                        onClick={() =>
                          run(async () =>
                            setSelected(
                              await rpc('approvals.decide', {
                                id: selected.id,
                                revision: selected.revision,
                                decision: 'reject',
                                confirmed: true,
                              }),
                            ),
                          )
                        }
                      >
                        {' '}
                        {t('Reject')}{' '}
                      </Button>
                    </div>
                  )}
                  {selected.state === 'unknown' && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        run(async () =>
                          setSelected(await rpc('approvals.inspect', { id: selected.id })),
                        )
                      }
                    >
                      {' '}
                      {t('Inspect receipt (does not retry)')}{' '}
                    </Button>
                  )}
                </article>
              )}
            </>
          )}
          {page === 'scheduler' && (
            <>
              {rows.jobs?.map((j: any) => (
                <div className="card" key={j.id}>
                  <h3>{t(j.name)}</h3>
                  <p>
                    {t(rows.providers?.find((p:any)=>p.id===j.provider)?.label??j.provider)} · {j.enabled ? t('已启用') : t('已停用')}
                    {j.blocked ? t(' · blocked: reconcile unknown execution') : ''}
                  </p>
                  <button
                    onClick={() => {
                      const [first] = Object.entries(j.input ?? {});
                      setForm({
                        ...j,
                        originalInput: j.input,
                        argumentKey: first?.[0],
                        argumentValue: first?.[1],
                      });
                    }}
                  >
                    {t('Edit')}
                  </button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      run(() => rpc('scheduler.run', { id: j.id, requestId: crypto.randomUUID() }))
                    }
                  >
                    {' '}
                    {t('Run once')}{' '}
                  </Button>
                </div>
              ))}
              <h3>{t('Executions')}</h3>
              {rows.runs?.map((r: any) => (
                <p key={r.id}>
                  <AppTime at={r.startedAt} detail/> · {r.reconciled?t('已核对'):statusText(r.state)}
                  {r.state === 'unknown' && (
                    <button
                      onClick={async () => {
                        if (
                          await confirmAction({
                            title: t('确认已核对执行结果？'),
                            description: t('确认外部影响后结束此条未知执行，不会重新执行。'),
                            confirmLabel: t('标记已核对'),
                          })
                        )
                          run(() => rpc('scheduler.resolve', { id: r.id, confirmed: true }));
                      }}
                    >
                      {' '}
                      {t('Mark reconciled')}{' '}
                    </button>
                  )}
                </p>
              ))}
            </>
          )}
          {page === 'backup' && rows.last && (
            <>
              <h3>{t('Last complete backup')}</h3>
              <p>{rows.last.directory}</p>
              <p>
                {rows.last.files} {t('files ·')} {(rows.last.bytes / 1048576).toFixed(2)}{' '}
                {t('MB ·')} {rows.last.at}
              </p>
            </>
          )}
          {page === 'notifications' &&
            rows.items?.map((n: any) => (
              <div className="inbox-notice" key={n.id}>
                <h3>{n.title}</h3>
                <p>{n.text}</p>
                <small>
                  <AppTime at={n.createdAt}/> · {t(n.state==='read'?'已读':'未读')}
                </small>
                {n.state!=='read' && <button className="text-button" onClick={() => run(() => rpc('notifications.read', { id: n.id }))}>{t('Mark read')}</button>}
                {rows.channels
                  ?.filter((c: any) => c.state === 'active')
                  .map((c: any) => (
                    <button
                      key={c.id}
                      onClick={() =>
                        run(() => rpc('notifications.deliver', { id: n.id, provider: c.id }))
                      }
                    >
                      {t(c.label)}
                    </button>
                  ))}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
