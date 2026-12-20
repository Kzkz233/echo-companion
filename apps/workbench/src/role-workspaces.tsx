import { useState } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button, PathInput } from './ui.tsx';

type Access = 'none' | 'read' | 'write';
type WorkerRoot = { path: string; write: boolean };

function directoryKey(path: string) {
  return /^[a-z]:[\\/]|^\\\\/i.test(path)
    ? path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
    : path.replace(/\/+$/, '');
}

export function RoleWorkspaces({ personaId, workers, onChange }: {
  personaId: string;
  workers: WorkerRoot[];
  onChange: (workers: WorkerRoot[]) => void;
}) {
  const [path, setPath] = useState('');
  const [editing, setEditing] = useState<string>();
  const [issue, setIssue] = useState('');
  const [draftRows, setDraftRows] = useState<string[]>([]);
  const rows = [...new Set([...workers.map(row => row.path), ...draftRows])];
  const endEdit = () => {
    setEditing(undefined);
    setPath('');
    setIssue('');
  };
  const savePath = async () => {
    const entered = path.trim();
    if (!entered) return;
    let next: string;
    try {
      ({ path: next } = await rpc('persona.character.workspace', { id: personaId, path: entered }));
    } catch (error) {
      setIssue((error as Error).message);
      return;
    }
    if (rows.some(directory => directory !== editing && directoryKey(directory) === directoryKey(next))) {
      setIssue(t('该工作目录已添加。'));
      return;
    }
    if (editing) {
      const replace = (directory: string) => directory === editing ? next : directory;
      onChange(workers.map(row => ({ ...row, path: replace(row.path) })));
      setDraftRows(old => old.map(replace));
    } else {
      setDraftRows(old => [...old, next]);
    }
    endEdit();
  };
  const remove = (directory: string) => {
    onChange(workers.filter(row => row.path !== directory));
    setDraftRows(old => old.filter(row => row !== directory));
    if (editing === directory) endEdit();
  };
  const useDefault = async () => {
    setIssue('');
    try {
      const result = await rpc('persona.character.workspace', { id: personaId }) as { path: string };
      const existing = rows.find(directory => directoryKey(directory) === directoryKey(result.path));
      if (!existing) onChange([...workers, {path:result.path, write:false}]);
      endEdit();
    } catch (error) {
      setIssue((error as Error).message);
    }
  };
  const select = (label: string, directory: string, access: Access, change: (access: Access) => void) => (
    <select aria-label={t(label) + ' · ' + directory} value={access} onChange={(event) => change(event.target.value as Access)}>
      <option value="none">{t('不单独授权')}</option>
      <option value="read">{t('只读')}</option>
      <option value="write">{t('读写')}</option>
    </select>
  );
  return <div className="role-workspaces">
    <p className="muted">{t('目录权限适用于子任务，也包含所选目录下的子目录。')}</p>
    {rows.length > 0 && <table>
      <thead><tr><th>{t('工作目录')}</th><th>{t('可委派')}</th><th>{t('操作')}</th></tr></thead>
      <tbody>{rows.map((directory) => {
        const grant = workers?.find((row) => row.path === directory);
        return <tr key={directory}>
          <th scope="row" title={directory}>{directory}</th>
          {workers && <td>{select('可委派', directory, grant ? (grant.write ? 'write' : 'read') : 'none', (access) => {
            const rest = workers.filter((row) => row.path !== directory);
            onChange(access === 'none' ? rest : [...rest, { path: directory, write: access === 'write' }]);
          })}</td>}
          <td><div className="row wrap">
            <Button secondary aria-label={t('编辑目录') + ' · ' + directory} onClick={() => {
              setEditing(directory);
              setPath(directory);
              setIssue('');
            }}>{t('编辑')}</Button>
            <Button secondary aria-label={t('移除目录') + ' · ' + directory} onClick={() => remove(directory)}>
              {t('移除')}
            </Button>
          </div></td>
        </tr>;
      })}</tbody>
    </table>}
    <div className="row wrap">
      <PathInput label={t(editing ? '编辑目录' : '工作目录')} value={path} onChange={setPath} directory />
      <Button secondary disabled={!path.trim()} onClick={savePath}>
        {t(editing ? '保存目录' : '添加目录')}
      </Button>
      {editing
        ? <Button secondary onClick={endEdit}>{t('取消')}</Button>
        : <Button secondary onClick={useDefault}>{t('使用默认工作目录')}</Button>}
    </div>
    <small>{t(editing
      ? '修改路径后，子任务的目录授权随之更新。'
      : '默认目录只读。移除授权会保留目录和文件。')}</small>
    {issue && <p className="danger" role="alert">{issue}</p>}
  </div>;
}
