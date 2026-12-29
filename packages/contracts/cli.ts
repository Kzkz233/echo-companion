// This is the public projection, not a second operation validator.
// Fields not bound to a switch are accepted via --input; the registered schema owns validation.
type Command = {
  operation: string;
  externalScope?: string;
  args?: string[];
  write?: boolean;
  confirm?: boolean;
  action?: string;
  required?: string[];
  flags?: string[];
};
const entries: Record<string, Command> = {};
function add(
  name: string,
  operation: string,
  args: string[] = [],
  flags: string[] = [],
  options: Partial<Command> = {},
) {
  entries[name] = { operation, args, flags, ...options };
}
const vault = ['vault'];
add('knowledge import', 'knowledge.import-job', ['source'], ['vault', 'folder'], {
  required: vault,
  write: true,
});
add(
  'knowledge search',
  'knowledge.searchAdvanced',
  ['query'],
  ['vault', 'folder', 'strategy', 'limit', 'archived'],
);
add('knowledge inspect', 'knowledge.graph', ['id'], vault, { required: vault });
for (const verb of ['list', 'vaults', 'collections', 'jobs', 'parsers'])
  add(
    'knowledge ' + verb,
    'knowledge.' + verb,
    [],
    verb === 'vaults' || verb === 'parsers' ? [] : vault,
  );
for (const verb of [
  'read',
  'source',
  'revisions',
  'reparse',
  'restore-revision',
  'rebind',
  'attach',
]) {
  const write = ['reparse', 'restore-revision', 'rebind', 'attach'].includes(verb);
  add(
    'knowledge ' + verb,
    'knowledge.' + verb,
    ['id'],
    [...vault, ...(verb === 'read' ? ['limit', 'offset'] : write ? ['revision'] : [])],
    { write, required: verb === 'read' ? [] : vault, confirm: write },
  );
}
for (const action of ['move', 'archive', 'restore', 'delete'])
  add(
    'knowledge ' + action,
    'knowledge.maintain',
    ['id'],
    ['vault', 'revision', ...(action === 'move' ? ['folder'] : [])],
    {
      write: true,
      action,
      required: action === 'move' ? ['vault', 'folder'] : vault,
      confirm: true,
    },
  );
add('knowledge save', 'knowledge.save', [], ['vault', 'revision'], {
  write: true,
  confirm: true,
  required: vault,
});
add('knowledge pipeline show', 'knowledge.pipeline.status');
add('knowledge pipeline save', 'knowledge.pipeline.save', [], [], { write: true, confirm: true });
add('knowledge migrate plan', 'semantic.migration.plan', [], ['vault', 'reparse'], { write: true });
for (const verb of ['apply', 'status', 'pause', 'resume', 'rollback'])
  add(
    'knowledge migrate ' + verb,
    'semantic.migration.' + (verb === 'apply' ? 'start' : verb),
    ['status', 'pause'].includes(verb) ? [] : [verb === 'apply' ? 'planId' : 'id'],
    [],
    { write: verb !== 'status', confirm: verb !== 'status' },
  );
add('knowledge coverage', 'semantic.status', [], ['vault']);
add('knowledge index', 'semantic.index', [], ['vault'], {
  required: ['vault'],
  write: true,
  confirm: true,
});
for (const [area, names] of Object.entries({
  zotero: 'status browse search item collections refresh importAttachment setCollections note link',
  agenda: 'list calendar save remove reschedule undo',
  mail: 'headers list read draft folders sync',
  memory: 'browse search read change',
  backup: 'status inspect run',
  automation: 'types instances save remove',
  work: 'list',
})) {
  for (const name of names.split(' ')) {
    const write =
      'refresh importAttachment setCollections note link save remove reschedule undo draft sync change run'
        .split(' ')
        .includes(name);
    const verb = name.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
    add(
      area + ' ' + verb,
      area + '.' + name,
      name === 'search'
        ? ['query']
        : name === 'item'
          ? ['key']
          : name === 'importAttachment'
            ? ['attachment']
            : name === 'read'
              ? ['id']
              : [],
      ['memory', 'work'].includes(area) ? ['companion'] : [],
      { write, confirm: write },
    );
  }
}
add('message targets', 'outputs.targets', [], ['companion']);
add('message send', 'outputs.notify', [], ['companion'], { write: true, confirm: true });
add('message history', 'outputs.list', [], ['companion']);
add('automation history', 'automation.history');
add('backup verify', 'backup.inspect');
add('mail attachments','mail.attachments',['id']);
add('mail download','mail.download',['id','part'],[],{write:true,confirm:true});
add('mail send', 'mail-actions.propose', [], [], { write: true, confirm: true });
// Explicit external projection. Owner-only operations (deletion, delivery,
// administration, import by host path, etc.) are never implied by "read".
export const cliScopes = [
  {id:'knowledge.read',label:'读取知识库',commands:['knowledge search','knowledge list','knowledge read','knowledge vaults','knowledge collections','knowledge inspect','knowledge coverage']},
  {id:'zotero.read',label:'读取文献',commands:['zotero status','zotero browse','zotero search','zotero item','zotero collections']},
  {id:'memory.read',label:'读取伙伴记忆',commands:['memory browse','memory search','memory read']},
  {id:'agenda.read',label:'读取日程',commands:['agenda list','agenda calendar']},
  {id:'agenda.write',label:'新增和修改日程',write:true,commands:['agenda save','agenda reschedule']},
  {id:'mail.read',label:'读取邮件',commands:['mail headers','mail list','mail read','mail folders','mail attachments']},
  {id:'mail.attachments',label:'下载邮件附件',write:true,commands:['mail download']},
  {id:'mail.draft',label:'起草邮件',write:true,commands:['mail draft']},
  {id:'work.read',label:'读取任务与运行记录',commands:['work list','automation history']},
];
for(const group of cliScopes) for(const name of group.commands){
  if(!entries[name]||!!group.write!==!!entries[name].write)throw Error('Invalid CLI scope: '+name);
  entries[name].externalScope=group.id;
}
export const cliCommands: Readonly<Record<string, Command>> = Object.freeze(entries);
export function helpFor(prefix: string) {
  return Object.entries(cliCommands)
    .filter(([name]) => !prefix || name === prefix || name.startsWith(prefix + ' '))
    .map(([name, c]) => {
      const options = (c.flags ?? []).map((k) => {
        const flag =
          '--' +
          k +
          (['reparse', 'archived'].includes(k)
            ? ''
            : ' ' + (k === 'folder' ? 'PATH' : k === 'vault' ? 'ID' : k.toUpperCase()));
        return c.required?.includes(k) ? flag : '[' + flag + ']';
      });
      return [
        'echo-companion',
        name,
        ...(c.args ?? []).map((k) => (k === 'source' ? 'PATH' : k.toUpperCase())),
        ...options,
        '[--input FILE]',
        ...(c.write
          ? ['[--request-id ID]', '[--dry-run]', ...(c.confirm ? ['--confirm'] : [])]
          : []),
      ].join(' ');
    })
    .join('\n');
}
