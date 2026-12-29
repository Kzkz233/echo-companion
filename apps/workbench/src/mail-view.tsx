import {PageHeading} from './page-header.tsx';
import {BatchToggle,ReaderBack,ReaderTask} from './reader-controls.tsx';
import { AppTime } from './message-time.tsx';
import { CredentialInput } from './credential-input.tsx';
import { t, statusText } from './i18n.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { rpc } from './client.ts';
import { mailProviders } from '../../../plugins/mail/providers.ts';
import { Button, EmptyState, Icon, useConfirm, sameData, requestNavigation, useUnsavedChanges } from './ui.tsx';
export function MailView({ data, act }: any) {
  const [tab, setTab] = useState('inbox'),
    [rows, setRows] = useState<any>({ accounts: [], messages: [], drafts: [] }),
    [account, setAccount] = useState(''),
    [query, setQuery] = useState(''),
    [folder, setFolder] = useState(':inbox'),
    [unread,setUnread] = useState(false),
    [batch,setBatch] = useState(false),
    [checked, setChecked] = useState<string[]>([]),
    [moveTarget, setMoveTarget] = useState(''),
    [selected, setSelected] = useState<any>(),
    [loading, setLoading] = useState(true),
    [reading, setReading] = useState(false),
    [issue, setIssue] = useState(''),
    [editing, setEditing] = useState<any>(),
    [draft, setDraft] = useState<any>();
  const [tools,showTools]=useState(false);
  const [exported,setExported]=useState<any>();
  const [retrieving,setRetrieving]=useState(false);
  const download=async(input:{id?:string;ids?:string[];part?:string;pdfOnly?:boolean})=>{
    if(retrieving)return;
    setRetrieving(true);setExported(undefined);
    try{
      const file=await act(()=>rpc('mail.download',input),'',false);
      if(file)setExported(file);
    }finally{setRetrieving(false)}
  };
  const activeAccount = account || (rows.accounts.length===1 ? rows.accounts[0].id : '');
  const loadParts=async()=>{
    if(retrieving||!selected)return;
    setRetrieving(true);
    const version=readRevision.current;
    try{
      const parts=await act(()=>rpc('mail.attachments',{id:selected.id}),'',false);
      if(parts&&version===readRevision.current)setSelected({...selected,attachments:parts});
    }finally{setRetrieving(false)}
  };
  const mailbox = folder===':inbox' ? undefined : folder || undefined;
  const clearReading=()=>{readRevision.current++;setSelected(undefined);setReading(false)};
  const clearSelection=()=>{setChecked([]);setMoveTarget('');setBatch(false)};
  const changeScope=()=>{clearReading();clearSelection();setRows((old:any)=>({...old,messages:[],hasMore:false,cursor:undefined}))};
  const organize=data.plugins.some((p:any)=>p.id==='mail-actions'&&p.enabled);
  const revision = useRef(0),
    readRevision = useRef(0),
    accountBaseline = useRef<any>(undefined),
    draftBaseline = useRef<any>(undefined);
  const accountDirty = Boolean(editing && !sameData(editing, accountBaseline.current));
  const draftDirty = Boolean(draft && !sameData(draft, draftBaseline.current));
  useUnsavedChanges(accountDirty || draftDirty, '邮件');
  const leave = (action: () => void) =>
    requestNavigation(() => {
      setEditing(undefined);
      setDraft(undefined);
      action();
    });
  const load = useCallback(
    async (more = false) => {
      const version = ++revision.current;
      setLoading(true);
      setIssue('');
      try {
        const result = await rpc('mail.list', {
          accountId: account || undefined,
          mailbox, inboxOnly:folder===':inbox',unreadOnly:unread,
          query:query.trim(),
          before: more ? rows.cursor : undefined,
        });
        if (version === revision.current)
          setRows((old: any) => ({
            ...result,
            messages: more ? [...old.messages, ...result.messages] : result.messages,
          }));
      } catch (e) {
        if (version === revision.current) setIssue((e as Error).message);
      } finally {
        if (version === revision.current) setLoading(false);
      }
    },
    [account, query, folder, unread, rows.cursor],
  );
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const timer = setTimeout(
      () => {
        void loadRef.current();
      },
      query ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      revision.current++;
    };
  }, [account, query, folder, unread]);
  useEffect(() => {
    const listener = (event: any) => {
      if (['connection.ready', 'mail.updated'].includes(event.detail.type)) void loadRef.current();
    };
    window.addEventListener('echo-event', listener);
    return () => window.removeEventListener('echo-event', listener);
  }, []);
  const run = async (fn: () => Promise<any>, message: string) => {
    const result = await act(fn, message);
    if (result) await loadRef.current();
    return result;
  };
  const confirm = useConfirm();
  const [undo,undoWith]=useState<{ids:string[];action:string}>();
  const [resultNote,note]=useState('');
  const [applying,apply]=useState(false);
  const mailBusy=useRef(false);
  // A direct click is the decision for a reversible flag change. External callers
  // still need their own approval. Keep the frozen snapshot and per-item receipts.
  async function saveDraft(quiet=false){
    const result=await run(()=>rpc('mail.draft',{...draft,to:draft.to.split(/[,;；，]/).map((s:string)=>s.trim()).filter(Boolean)}),quiet?'':t('草稿已保存'));
    if(!result)return;
    const saved={...result,to:result.to.join(', ')};
    draftBaseline.current=saved;
    setDraft(saved);
    return saved;
  }
  const performMail=async(action:string,ids:string[]=checked,reverting=false)=>{
    if(mailBusy.current)return;
    mailBusy.current=true;
    apply(true);
    note('');
    try{
      const flag=action==='read'||action==='unread';
      const changed=flag?ids.filter(id=>{
        const m=rows.messages.find((v:any)=>v.id===id);
        return reverting||!m||!Array.isArray(m.flags)||m.flags.includes('\\Seen')!==(action==='read');
      }):ids;
      if(flag&&!changed.length){setChecked([]);note(t('邮件标记没有变化'));return;}
      const send=action==='send';
      const current=send&&(!draft.id||draftDirty)?await saveDraft(true):draft;
      if(send&&!current)return;
      const command={requestId:crypto.randomUUID(),action:send?{draftId:current.id}:
        {ids:changed,action,...(action==='move'?{target:moveTarget}:{})}};
      let confirmation:string|undefined;
      if(!flag){
        const preview=await act(()=>rpc('mail-actions.direct',command),'',false);
        if(preview?.state!=='preview')return;
        if(!await confirm({title:t(send?'确认发送邮件？':action==='trash'?'移至废纸篓？':action==='archive'?'归档邮件？':'移动邮件？'),
          description:<div className="readable-pre">{preview.details.map((d:any,i:number)=><p key={i}>{t(d.label)} · {d.value}</p>)}</div>,
          confirmLabel:t(send?'发送邮件':'确认'),danger:action==='trash'}))return;
        confirmation=preview.revision;
      }
      const result=await run(()=>rpc('mail-actions.direct',{...command,confirmation}),'');
      if(!result)return;
      setChecked([]);
      undoWith(undefined);
      if(result.state==='succeeded'){
        if(flag&&!reverting)undoWith({ids:changed,action:action==='read'?'unread':'read'});
        if(send){setDraft(undefined);draftBaseline.current=undefined;}
        note(t(send?'邮件已发送':'邮件已更新'));
      }else note(t('部分操作尚未确认，请到处理记录核对，避免重复执行。'));
    }finally{mailBusy.current=false;apply(false)}
  };
  const beginAccount = (value?: any) =>
    leave(() => {
      const initial = value
        ? { ...value }
        : {
            id: crypto.randomUUID(),
            provider: 'qq',
            name: '',
            user: '',
            from: '',
            mailbox: 'INBOX',
            syncSent: true,
            imap: { ...mailProviders[0].imap },
            smtp: { ...mailProviders[0].smtp },
          };
      accountBaseline.current = initial;
      setEditing(initial);
    });
  useEffect(() => {
    if (editing)
      document
        .querySelector('.account-editor')
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [Boolean(editing)]);
  const beginDraft = (value?: any) =>
    leave(() => {
      const initial = value
        ? { ...value, to: value.to.join(', ') }
        : { accountId: activeAccount || rows.accounts[0]?.id, to: '', subject: '', text: '' };
      draftBaseline.current = initial;
      setDraft(initial);
      setTab('drafts');
    });
  const replyTo = (message:any) => {
    const addresses=String(message.from??'').match(/[\w.!#$%&'*+\-/=?^_\x60{|}~]+@[\w.-]+\.[a-z]{2,}/gi)??[];
    const subject=String(message.subject??'');
    beginDraft({accountId:message.accountId,to:addresses.length===1?addresses:[],
      subject:/^re:/i.test(subject)?subject:'Re: '+subject,text:''});
  };
  const field = (label: string, key: string, type = 'text', required = false) => (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        type={type}
        required={required}
        value={editing?.[key] ?? ''}
        onChange={(e) => {
          const next = { ...editing, [key]: e.target.value };
          if (key === 'user' && (!editing.from || editing.from === editing.user))
            next.from = e.target.value;
          setEditing(next);
        }}
      />
    </label>
  );
  return (
    <div className="mail-page reading-surface">
      {resultNote&&<div role="status" className="row">{resultNote}
        {undo&&<button className="text-button" disabled={applying} onClick={()=>performMail(undo.action,undo.ids,true)}>{t('撤销标记')}</button>}</div>}
<PageHeading>      <div className="page-title page-title-actions">
        <div>
          <h1>{t(tab==='accounts'?'账户设置':'邮箱')}</h1>
        </div>
        <div className="row">
        <Button secondary onClick={()=>leave(()=>setTab(tab==='accounts'?(folder===':inbox'?'inbox':'folders'):'accounts'))}><Icon name="settings" size={16}/>{t(tab==='accounts'?'返回邮件':'账户设置')}</Button>
        <Button disabled={!rows.accounts.length} onClick={() => beginDraft()}>
          <Icon name="plus" size={16} />
          {t('写邮件')}
        </Button>
        </div>
      </div></PageHeading>
      {tab!=='accounts'&&<div className="view-tabs" role="tablist" aria-label={t('邮件视图')}>
        {[
          ['inbox', '收件箱'],
          ['folders', '全部邮件'],
          ['drafts', '草稿与发送'],
        ].map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'selected' : ''}
            onClick={() => {if(tab!==id)leave(() => {
              if(id!=='drafts'){changeScope();setFolder(id==='inbox'?':inbox':'');setUnread(false)}
              setTab(id)
            })}}
          >
            {t(label)}
            {id === 'drafts' && rows.drafts.length > 0 && (
              <span className="count-badge">{rows.drafts.length}</span>
            )}
          </button>
        ))}
      </div>}
      {issue && (
        <div className="error" role="alert">
          {issue}
        </div>
      )}
      {(tab === 'inbox'||tab==='folders') && (
        <>
          {selected&&!batch&&<button className="quiet-control filter-toggle" aria-expanded={tools} onClick={()=>showTools(v=>!v)}><Icon name="search" size={15}/>{t('搜索与筛选')}{query?' · '+query:''}</button>}
          <div className="mail-tools" hidden={!!selected&&!tools&&!batch}>
            <label className="search-control">
              <Icon name="search" size={16} />
              <input
                aria-label={t('搜索邮件')}
                placeholder={t('搜索主题、发件人或已读正文')}
                value={query}
                onChange={(e) => {changeScope();setQuery(e.target.value)}}
              />
            </label>
            <select
              aria-label={t('邮件账户筛选')}
              value={account}
              onChange={(e) => {
                setAccount(e.target.value);
                setFolder(tab==='inbox'?':inbox':'');
                changeScope();
              }}
            >
              <option value="">{t('全部账户')}</option>
              {rows.accounts.map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            {activeAccount && tab==='folders' && (
              <select
                aria-label={t('邮件文件夹')}
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value);
                  changeScope();
                }}
              >
                <option value="">{t('全部已同步文件夹')}</option>
                {(rows.accounts.find((a: any) => a.id === activeAccount)?.folders ?? []).map((f: any) => (
                  <option key={f.path} value={f.path}>
                    {f.name}
                  </option>
                ))}
              </select>
            )}
            <Button
              secondary
              disabled={!activeAccount || loading}
              title={!activeAccount ? t('先选择一个账户') : ''}
              onClick={() =>
                run(
                  () => rpc('mail.sync', { accountId: activeAccount, mailbox: folder===':inbox'?rows.accounts.find((a:any)=>a.id===activeAccount)?.mailbox:mailbox }),
                  t('邮件已同步'),
                )
              }
            >
              <Icon name="review" size={15} />
              {t('同步')}
            </Button>
            <button className="secondary" aria-pressed={unread} onClick={()=>{changeScope();setUnread(!unread)}}>{t('只看未读')}</button>
            <BatchToggle active={batch} onChange={v=>{clearSelection();setBatch(v)}}/>
          </div>
          {retrieving&&<p role="status" className="muted">{t('正在下载附件…')}</p>}
          {exported&&<div className="mail-export" role="status">
            <span>{exported.name} · {t('已保存 {count} 个文件',{count:exported.count})}
              {exported.duplicates>0&&' · '+t('已去重 {count} 个',{count:exported.duplicates})}
              {exported.skippedMessages>0&&' · '+t('{count} 封没有匹配附件',{count:exported.skippedMessages})}
            </span>
            {'__TAURI_INTERNALS__' in window?<button className="text-button" onClick={()=>act(()=>rpc('mail.revealDownload',{folderId:exported.folderId}),'',false)}>{t('在文件夹中显示')}</button>:<code>{exported.path}</code>}
            <button className="icon-button" aria-label={t('关闭')} onClick={()=>setExported(undefined)}><Icon name="close" size={15}/></button>
          </div>}
          {checked.length > 0 && (
            <div className="selection-toolbar">
              <strong>
                {t('已选择')} {checked.length}
              </strong>
              <Button secondary disabled={retrieving} onClick={()=>download({ids:checked,pdfOnly:true})}>{t('打包 PDF')}</Button>
              <Button secondary disabled={retrieving} onClick={()=>download({ids:checked})}>{t('打包全部附件')}</Button>
              <small>{t('同一账号最多选择 20 封')}</small>
              {organize&&<>
              {['read', 'unread', 'archive', 'trash'].map((action) => (
                <Button
                  secondary
                  key={action}
                  disabled={applying||!data.plugins.some((p: any) => p.id === 'mail-actions' && p.enabled)}
                  onClick={() => void performMail(action)}
                >
                  {t(
                    (
                      {
                        read: '标为已读',
                        unread: '标为未读',
                        archive: '归档邮件',
                        trash: '移至废纸篓',
                      } as any
                    )[action],
                  )}
                </Button>
              ))}
              <select
                aria-label={t('目标文件夹')}
                value={moveTarget}
                onChange={(e) => setMoveTarget(e.target.value)}
              >
                <option value="">{t('选择目标文件夹')}</option>
                {(rows.accounts.find((a: any) => a.id === activeAccount)?.folders ?? []).map((f: any) => (
                  <option key={f.path} value={f.path}>
                    {f.name}
                  </option>
                ))}
              </select>
              <Button
                secondary
                disabled={!moveTarget||applying}
                onClick={()=>void performMail('move')}
              >
                {t('移动')}
              </Button></>}
            </div>
          )}
          <div className={'mail-layout reader-split'+(selected?' reading':'')}>
            <div className="mail-items" aria-busy={loading}>
              {rows.messages.map((mail: any) => (
                <div className={'mail-select-row'+(batch?' selecting':'')} key={mail.id}>
                  {batch&&<input
                    type="checkbox"
                    disabled={!checked.includes(mail.id)&&(checked.length>=20||checked.length>0&&rows.messages.find((m:any)=>m.id===checked[0])?.accountId!==mail.accountId)}
                    aria-label={t('选择邮件') + ' ' + mail.subject}
                    checked={checked.includes(mail.id)}
                    onChange={(e) =>
                      setChecked(
                        e.target.checked
                          ? [...checked, mail.id].slice(0, 20)
                          : checked.filter((id) => id !== mail.id),
                      )
                    }
                  />}
                  <button
                    key={mail.id}
                    className={
                      'mail-item ' +
                      (selected?.id === mail.id ? 'selected ' : '') +
                      (Array.isArray(mail.flags) && !mail.flags.includes('\\Seen') ? 'unread' : '')
                    }
                    onClick={async () => {
                      const version = ++readRevision.current;
                      setSelected(mail);showTools(false);
                      setReading(true);
                      const full = await act(() => rpc('mail.read', { id: mail.id }), '',false);
                      if (version === readRevision.current) {
                        if (full) setSelected(full);
                        setReading(false);
                      }
                    }}
                  >
                    <div className="row between">
                      <strong>{mail.from.replace(/<.*>/, '').trim() || mail.from}</strong>
                      <AppTime at={mail.date}/>
                    </div>
                    <b>{mail.subject || t('（无主题）')}</b>
                    <small className={mail.attachmentCount?'attachment-count':''}>
                      {rows.accounts.find((a: any) => a.id === mail.accountId)?.name}
                      {tab==='folders'?' · '+mail.mailbox:''}
                      {mail.attachmentCount ? ' · ' + mail.attachmentCount + t(' 个附件') : ''}
                    </small>
                  </button>
                </div>
              ))}
              {!rows.messages.length && !loading && (
                <EmptyState
                  icon="mail"
                  title={rows.accounts.length ? t('没有匹配的邮件') : t('还没有邮件账户')}
                >
                  {rows.accounts.length
                    ? t('可以切换文件夹、清除筛选或同步邮件。')
                    : <Button onClick={() => leave(() => { setTab('accounts'); beginAccount(); })}>{t('添加邮箱账户')}</Button>}
                </EmptyState>
              )}
              {loading && (
                <div className="chat-loading">
                  <span className="spinner" />
                  {t('正在读取邮件列表')}
                </div>
              )}
              {rows.hasMore && (
                <Button secondary disabled={loading} onClick={() => loadRef.current(true)}>
                  {t('加载更多')}
                </Button>
              )}
              <div className="mail-list-footer">
                <span>
                  {rows.messages.length} {t('封已加载')}
                </span>
                {activeAccount && (
                  <button
                    className="text-button"
                    onClick={() =>
                      run(
                        () =>
                          rpc('mail.backfill', {
                            accountId: activeAccount,
                            mailbox,
                          }),
                        t('已向前加载一批历史元数据'),
                      )
                    }
                  >
                    {t('加载更早的邮件')}
                  </button>
                )}
              </div>
            </div>
            <div className="mail-reader">
              {selected ? (
                <>
                  <div className="mail-reader-heading">
                    <div className="reader-controls">
                      <ReaderBack back={clearReading}/>
                      <details className="mail-envelope" key={selected.id}>
                        <summary>{selected.from?.replace(/<.*>/,'').trim()||selected.from}</summary>
                    <p>
                      {t('发件人：')}
                      {selected.from}
                    </p>
                    {selected.to && (
                      <p>
                        {t('收件人：')}
                        {selected.to}
                      </p>
                    )}
                      </details>
                      <AppTime at={selected.date}/>
                    </div>
                    <h2>{selected.subject || t('（无主题）')}</h2>
                  </div>
                  {reading ? (
                    <div className="chat-loading">
                      <span className="spinner" />
                      {t('正在读取正文')}
                    </div>
                  ) : selected.text !== undefined||selected.bodyOmitted ? (
                    <>
                      {selected.bodyOmitted?<p>{t('正文过大，已单独加载附件清单。')}</p>:<pre className="mail-body">{selected.text || t('（空正文）')}</pre>}
                      {!!selected.attachments?.length&&<div className="mail-attachments">
                        {selected.attachments.some((a:any)=>!a.part)&&<button className="text-button" disabled={retrieving} onClick={loadParts}>{t('连接邮箱获取附件')}</button>}
                        <div className="row between"><strong>{t('附件')} · {selected.attachments.length}</strong>
                        {selected.attachments.length>1&&<button className="text-button" disabled={retrieving} onClick={()=>download({id:selected.id})}>{t('打包全部附件')}</button>}</div>
                        {selected.attachments.map((a:any,i:number)=><div className="mail-file-row" key={a.part??i}>
                          <span>{a.name||a.type}</span>
                          {a.part&&<button className="text-button" disabled={!a.part||retrieving} onClick={()=>download({id:selected.id,part:a.part})}>{t(a.part?'下载附件':'附件不可用')}</button>}
                        </div>)}
                      </div>}

                    </>
                  ) : (
                    <EmptyState title={t('正文未能读取')} icon="mail">
                      {t('重新选择此邮件可以再试一次。')}
                    </EmptyState>
                  )}
                  <div className="row wrap reader-reply">
                    <Button onClick={()=>replyTo(selected)}>{t('回复')}</Button>
                        <ReaderTask goal={t('请整理这封邮件的要点和待办：{subject}（邮件：{id}）',{subject:selected.subject||t('（无主题）'),id:selected.id})}/>
                  </div>
                </>
              ) : (
                <EmptyState title={t('选择一封邮件')} icon="mail">
                  {t('选择左侧邮件，查看正文和附件信息。')}
                </EmptyState>
              )}
            </div>
          </div>
        </>
      )}
      {tab === 'accounts' && (
        <div className="mail-account-layout">
          <div className="card">
            <div className="row between">
              <h2>{t('已配置账户')}</h2>
              <Button secondary onClick={() => beginAccount()}>
                <Icon name="plus" size={14} />
                {t('添加')}
              </Button>
            </div>
            {rows.accounts.map((a: any) => (
              <div className="account-entry" key={a.id}>
                <button className="account-row" onClick={() => beginAccount(a)}>
                  <span className="account-avatar">
                    <Icon name="mail" size={18} />
                  </span>
                  <span>
                    <b>{a.name}</b>
                    <small>
                      {a.user} ·{' '}
                      {t(mailProviders.find((p) => p.id === a.provider)?.name ?? '其他 IMAP 邮箱')}
                    </small>
                    <small>
                      {a.status ? statusText(a.status.state) : t('尚未同步')}
                      {a.status?.finishedAt ? <> · <AppTime at={a.status.finishedAt}/></> : ''}
                    </small>
                    {a.status?.message && <span className="warning">{t(a.status.message)}</span>}
                  </span>
                  <Icon name="chevron" size={14} />
                </button>
                <div className="row account-entry-actions">
                  <Button
                    secondary
                    onClick={() =>
                      run(() => rpc('mail.test', { accountId: a.id }), t('IMAP 与 SMTP 认证通过'))
                    }
                  >
                    {t('检查连接')}
                  </Button>
                  <Button
                    secondary
                    onClick={() =>
                      run(() => rpc('mail.folders', { accountId: a.id }), t('文件夹已更新'))
                    }
                  >
                    {t('发现文件夹')}
                  </Button>
                </div>
              </div>
            ))}
            {!rows.accounts.length && (
              <EmptyState title={t('添加你的第一个账户')} icon="mail">
                {t('使用邮箱提供的应用密码连接 IMAP 和 SMTP。')}
              </EmptyState>
            )}
          </div>
          {editing && (
            <div className="card account-editor">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const result = await run(
                    () =>
                      rpc('mail.configure', {
                        ...editing,
                        name: editing.name.trim() || editing.user,
                      }),
                    t('账户已保存'),
                  );
                  if (result) setEditing(undefined);
                }}
              >
                <h2>
                  {rows.accounts.some((a: any) => a.id === editing.id)
                    ? t('编辑账户')
                    : t('新账户')}
                </h2>
                <label className="field">
                  <span>{t('邮箱类型')}</span>
                  <select
                    value={editing.provider ?? 'custom'}
                    onChange={(e) => {
                      const p = mailProviders.find((p) => p.id === e.target.value)!;
                      setEditing({
                        ...editing,
                        provider: p.id,
                        imap: { ...p.imap },
                        smtp: { ...p.smtp },
                      });
                    }}
                  >
                    {mailProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {t(p.name)}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="setup-instruction">
                  {t(
                    mailProviders.find((p) => p.id === editing.provider)?.help ??
                      mailProviders[3].help,
                  )}{' '}
                  {mailProviders.find((p) => p.id === editing.provider)?.url && (
                    <a
                      href={mailProviders.find((p) => p.id === editing.provider)!.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t('设置说明')} ↗
                    </a>
                  )}
                </p>
                <div className="form-grid">
                  {field(t('账户名称'), 'name', 'text')}
                  {field(t('登录用户名'), 'user', 'text', true)}
                  {field(t('发件地址'), 'from', 'email', true)}
                  <CredentialInput label={t('授权码或应用密码')} reference={editing.passwordRef ?? ''} value={editing.password ?? ''} onChange={(password: string) => setEditing({ ...editing, password })} />
                </div>
                <label className="field">
                  <span>{t('网络连接')}</span>
                  <select
                    value={editing.network ?? 'direct'}
                    onChange={(e) => setEditing({ ...editing, network: e.target.value })}
                  >
                    <option value="direct">{t('直连')}</option>
                    <option value="environment-proxy">{t('HTTP(S) 环境代理')}</option>
                  </select>
                </label>
                <details
                  className="mail-server-settings"
                  open={['custom', 'institution'].includes(editing.provider)}
                >
                  <summary>{t('服务器设置')} · IMAP / SMTP</summary>
                  <div className="form-grid">
                    {(['imap', 'smtp'] as const).map((kind) => (
                      <fieldset key={kind}>
                        <legend>{kind.toUpperCase()}</legend>
                        <label className="field">
                          <span>{t('服务器')}</span>
                          <input
                            aria-label={kind.toUpperCase() + t(' 服务器')}
                            required
                            value={editing[kind].host}
                            onChange={(e) =>
                              setEditing({
                                ...editing,
                                [kind]: { ...editing[kind], host: e.target.value },
                              })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>{t('端口')}</span>
                          <input
                            type="number"
                            min="1"
                            max="65535"
                            required
                            value={editing[kind].port}
                            onChange={(e) =>
                              setEditing({
                                ...editing,
                                [kind]: { ...editing[kind], port: Number(e.target.value) },
                              })
                            }
                          />
                        </label>
                        <label className="toggle-field">
                          <span>{t('直接 TLS 连接')}</span>
                          <input
                            type="checkbox"
                            checked={editing[kind].secure}
                            onChange={(e) =>
                              setEditing({
                                ...editing,
                                [kind]: { ...editing[kind], secure: e.target.checked },
                              })
                            }
                          />
                        </label>
                      </fieldset>
                    ))}
                  </div>
                </details>
                <details>
                  <summary>{t('更多选项')}</summary>
                  {field(t('IMAP 文件夹'), 'mailbox')}
                  <label className="toggle-field">
                    <span>{t('同步已发送文件夹')}</span>
                    <input type="checkbox" checked={editing.syncSent ?? true}
                      onChange={(e) => setEditing({ ...editing, syncSent: e.target.checked })} />
                  </label>
                </details>
                <div className="form-actions">
                  <Button type="submit">{t('保存账户')}</Button>
                  <Button secondary onClick={() => leave(() => setEditing(undefined))}>
                    {t('取消')}
                  </Button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}
      {tab === 'drafts' && (
        <div className="mail-account-layout">
          <div className="card mail-drafts">
            <h2>{t('草稿与发送回执')}</h2>
            {rows.drafts.map((d: any) => (
              <button className="document-row" key={d.id} onClick={() => beginDraft(d)}>
                <div>
                  <b>{d.subject || t('（无主题）')}</b>
                  <small>
                    {d.to.join(', ')} · {statusText(d.state)}
                  </small>
                </div>
                <Icon name="chevron" size={14} />
              </button>
            ))}
            {!rows.drafts.length && (
              <EmptyState title={t('还没有草稿')} icon="mail">
                {t('写好内容后保存，发送前可核对收件人和正文。')}
              </EmptyState>
            )}
          </div>
          <div className="card">
            {draft ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if(mailBusy.current)return;
                  mailBusy.current=true;apply(true);
                  try{await saveDraft()}finally{mailBusy.current=false;apply(false)}
                }}
              >
                <h2>{draft.id ? t('查看与编辑草稿') : t('撰写邮件')}</h2>
                <label className="field">
                  <span>{t('发件账户')}</span>
                  <select
                    disabled={applying||draft.state && draft.state !== 'draft'}
                    value={draft.accountId}
                    onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}
                  >
                    {rows.accounts.map((a: any) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>{t('收件人')}</span>
                  <input
                    type="email"
                    multiple
                    required
                    aria-label={t('邮件收件人')}
                    disabled={applying||draft.state && draft.state !== 'draft'}
                    value={draft.to}
                    placeholder={t('多个地址以英文逗号分隔')}
                    onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('主题')}</span>
                  <input
                    aria-label={t('邮件主题')}
                    disabled={applying||draft.state && draft.state !== 'draft'}
                    value={draft.subject}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t('正文')}</span>
                  <textarea
                    aria-label={t('邮件正文')}
                    disabled={applying||draft.state && draft.state !== 'draft'}
                    rows={10}
                    value={draft.text}
                    onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                  />
                </label>
                {(!draft.state || draft.state === 'draft') && (
                  <div className="form-actions">
                    <Button type="submit" secondary disabled={applying}>{t('保存草稿')}</Button>
                    {(
                      <Button
                        type="button"
                        disabled={
                          applying || !draft.to.trim() ||
                          !data.plugins.some((p: any) => p.id === 'mail-actions' && p.enabled)
                        }
                        onClick={()=>void performMail('send')}
                      >
                        {t('去核对')}
                        <Icon name="arrow" size={14} />
                      </Button>
                    )}
                  </div>
                )}
                {draft.state === 'unknown' && (
                  <p className="warning">
                    {t('请到通知中心核对发送结果。')}
                  </p>
                )}
                {!data.plugins.some((p:any)=>p.id==='mail-actions'&&p.enabled)&&<p className="muted">{t('启用邮件操作后即可核对发送。')}</p>}
              </form>
            ) : (
              <EmptyState title={t('继续一封草稿，或写一封新邮件')} icon="mail">
                {t('发送前可在这里核对收件人和正文。')}
              </EmptyState>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
