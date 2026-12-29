// Isolated interactive product review. Only synthetic identities and a local
// fixture model; every conversation, decision, queue and receipt uses Echo.
import { z } from 'zod';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Application } from '../apps/server/application.ts';
import { serve } from '../apps/server/http.ts';
import { internal } from '../packages/kernel/registry.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { FakeBackend, submitFixtureReplies, until } from '../tests/helpers.ts';
import { seedProfile, seedRoutes } from './inference-fixture.ts';

const dir = await mkdtemp(join(tmpdir(), 'echo-companion-demo-'));
const project = resolve('.');
const workspace = join(dir, 'demo');
await mkdir(workspace);
const app = await Application.create({
  runtime: join(dir, 'runtime'),
  project,
  plugins: ['persona', 'delegation', 'approvals', 'notifications', 'memory','reflections','mail','mail-actions'],
});
app.clock.pause();
const backend = new FakeBackend();
app.router.backends.set('api', backend);
seedProfile(
  app,
  profileSchema.parse({
    id: 'preview',
    kind: 'api',
    name: '本地演示',
    model: 'preview',
    endpoint: 'http://127.0.0.1:1/v1',
    reasoningStyle: 'none',
  }),
);
seedRoutes(app, { chat: 'preview' });
app.store.set('memory.config',{planner:false});
for (const [title,folder,text] of [
  ['沿海散步笔记','旅行/周末','从灯塔往西走，是一段开阔的木栈道。\n\n## 日落前\n\n- 沿滨海步道走到西堤\n- 在白色长椅附近看日落\n- 返程可以坐环线巴士'],
  ['展馆开放时间','旅行/周末','周六、周日 10:00 至 18:00 开放。17:30 后停止入场。'],
  ['书架上的十月','阅读','把读完的书按心情归档。有空的时候，重新翻翻那些折过角的页。'],
  ['周五的讨论','工作/周会','下次碰面前，准备一份可以亲手操作的预览。'],
]) await app.knowledge.save('local',title,text,{path:folder+'/'+title+'.md'});
const sample='demo-mail';
app.store.put('mail-accounts',sample,{id:sample,name:'示例邮箱',mailbox:'INBOX',from:'me@example.invalid',user:'me@example.invalid',
 passwordRef:'no-credentials',provider:'custom',network:'direct',syncSent:false,
 imap:{host:'imap.example.invalid',port:993,secure:true},smtp:{host:'smtp.example.invalid',port:465,secure:true}});
app.store.put('mail-folders',sample,{items:[{path:'INBOX',name:'收件箱'},{path:'Archive',name:'归档'}]});
for(const [n,[subject,from,text]] of [
  ['周末的路线','林青','周六下午去海边吧。\n从灯塔开始走，应该正好能赶上日落。\n\n把路线图也附上了。'],
  ['你预订的书到馆了','南岸图书馆','你预订的《看不见的城市》已到馆。请在本周内取书。'],
  ['下周例会改到周二','Milo','新议程已整理好，下周二上午见。'],
  ['上个月的书单','南岸图书馆','这里是上个月的书单。']
].entries()){
 const at=new Date(Date.now()-(n+1)*3600000).toISOString();
 const id='letter-'+n;
 app.store.put('mail',id,{id,accountId:sample,mailbox:n===3?'Archive':'INBOX',uid:n+1,validity:'1',subject,
  from:from+' <sender'+n+'@example.invalid>',to:'me@example.invalid',date:at,seenAt:at,size:text.length,text,
  flags:n===0?[]:['\\Seen'],attachments:n?[]:[{name:'海边步行路线.pdf',bytes:183200,type:'application/pdf'}]});
}

const call = (op: string, input: any) => app.registry.call(op, input, internal);
const main = new Map<string, string>();
for (const name of ['Aria', 'Coda']) {
  const id = name.toLowerCase();
  const portrait = await readFile(
    join(project, 'apps/workbench/public/assets/starter-characters', id, 'portrait.webp'),
  );
  const role = await call('persona.character.commit', {
    requestId: 'demo-' + id,
    draft: {
      persona: {
        id,
        name,
        prompt: 'Offline demonstration.',
        portrait: 'data:image/webp;base64,' + portrait.toString('base64'),
      },
      features: ['delegation','memory','reflections'],
      profileId: 'preview',
      independentToolGrants: true,
      toolPermissions: ['delegation.read', 'delegation.write'],
      permissions: { pi: { tools: 'read', echoTools: 'granted' } },
      configurations: {
        delegation: {
          authorizationVersion: 3,
          autonomous: true,
          concurrency: 4,
          reportOnCompletion: true,
          workspaces: [{ path: workspace, write: false }],
          toolPermissions: [],
          approvals: 'deny',
        },
      },
      tasks: [
        {
          type: 'delegation.automations',
          id: 'daily-' + id,
          settings: {
            name: id === 'aria' ? '整理明天的日程' : '汇总今天的项目进展',
            mode: 'daily',
            hour: id === 'aria' ? 20 : 17,
            minute: 30,
            prompt: 'Summarize the day.',
            enabled: true,
            report: false,
            execution: { toolPermissions: [] },
          },
        },
      ],
    },
  });
  main.set(id, role.mainConversationId);
}
backend.responder = async (req) => {
  const meta = req.principal!;
  const body = req.messages.at(-1)!.text;
  const agent = {
    kind: 'agent' as const,
    ...meta,
    permissions: new Set(['delegation.read', 'delegation.write']),
  };
  const op = (name: string, v: any) => app.registry.call('delegation.' + name, v, agent);
  const reply = (text: string) => submitFixtureReplies(req, text);
  if (meta.conversationId !== main.get(meta.personaId)) {
    if (body.includes('周末散步')) {
      const answer = await req.onInteraction!(
        {
          kind: 'questions',
          questions: [
            {
              id: 'route',
              text: '周末想去哪里散步？',
              options: [{ label: '海边看日落' }, { label: '旧城逛书店' }],
            },
          ],
        },
        req.signal,
      );
      if (answer.decision !== 'answer') return { text: '已取消这次散步计划。' };
      await wait(1700, undefined, { signal: req.signal });
      return {
        text: answer.answers[0].selected[0].includes('海边')
          ? '周六 16:30 从灯塔出发，沿滨海步道走到西堤，17:40 看日落。'
          : '周六 14:00 从旧城地铁站出发，步行到独立书店，再去广场喝咖啡。',
      };
    }
    await wait(6000, undefined, { signal: req.signal });
    return {
      text: body.includes('展馆')
        ? '展馆周末 10:00 开馆，17:30 停止入场，18:00 闭馆。'
        : '本地演示完成，结果已交给伙伴。',
    };
  }
  if (body.includes('以下是任务执行结果')) {
    const rows = body
      .split('\n\n')
      .filter((s) => s.startsWith('{"taskId"'))
      .map((s) => JSON.parse(s));
    for (const row of rows)
      if (row.reviewable)
        await op('review', {
          taskId: row.taskId,
          attempt: row.attempt,
          decision: 'accepted',
          text: '已核对演示结果。',
        });
    return reply(
      rows
        .map((x) => x.summary)
        .filter(Boolean)
        .join('\n') || '这次任务已经结束。',
    );
  }
  if (/散步|展馆|委派/.test(body)) {
    const walk = body.includes('散步');
    await op('request', {
      requestId: randomUUID(),
      goal: walk ? '安排周末散步路线' : '核对展馆开放时间',
      acceptance: walk ? '确认偏好，提供合适的路线。' : '确认开馆和入场截止时间。',
      execution: { projectDirectory: workspace },
    });
    return reply(
      walk ? '周六下午留给散步吧。你选个去处，我来安排路线。' : '好，我去核对时间。你可以继续聊。',
    );
  }
  return reply(
    '这是独立预览。发「查展馆」试试后台委派，或发「散步」体验需要你做选择的任务。所有结果都是演示数据。',
  );
};
const chat = (personaId: string, text: string) =>
  app.router.send({ conversationId: main.get(personaId)!, requestId: randomUUID(), text });
await chat('coda', '你能帮我做什么？');
const first = await chat('aria', '想去散步，帮我安排一下周末吧。');
if (first.state !== 'succeeded') throw Error(first.error);
await until(() => app.router.workSessions.list('aria').some((t) => t.state === 'waiting'));
const primary = app.registry.call.bind(app.registry);
const taskEdit = z.object({id: z.string().refine(id => main.has(id)),changes: z.object({fields:z.array(z.never()).length(0)})});
const allowed =
  /^(system\.(bootstrap|status)|frontend\.(overview|badges|read)|conversations\.(messages|steer|send|enqueue|inputs|cancel|interactions|answer|references|toolCatalog)|work\.(list|cancel|contextOptions)|delegation\.(list|request|review|history|resume|lifecycle|cancel|steer)|automation\.(types|instances|history|catalog|recordedTasks|run)|inference\.options|profiles\.reasoning|notifications\.(list|read)|approvals\.(list|get|decide)|knowledge\.(list|jobs|collections|parsers|read|save|searchAdvanced|maintain|source|revisions)|memory\.(list|recall)|reflections\.list|mail\.(list|read|draft)|outputs\.targets|persona\.character\.(read|catalog|drafts)|executions?\.(list|get)|runs\.(list|get|items)|settings\.get)$/;
app.registry.call = async (name, input, caller, signal) => {
  const edit =
    name === 'persona.character.patch' &&
    taskEdit.safeParse(input).success;
  if (caller.kind === 'ui' && !edit && !allowed.test(name))
    throw Error('隔离预览不连接真实服务，也不会写入你的个人配置。');
  return primary(name, input, caller, signal);
};
const http = await serve(app, {
  webRoot: resolve(process.argv[3] ?? 'dist/web'),
});
const link =
  'http://127.0.0.1:' + http.port + '/?page=home#token=' + encodeURIComponent(http.token);
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
await writeFile(
  join(out, 'Echo.html'),
  '<!doctype html><meta charset="utf-8"><title>Echo Companion · 交互预览</title><script>location.replace(' +
    JSON.stringify(link) +
    ')</script>',
);
console.log('Preview ready.');
try {
  await wait(24 * 3600000);
} finally {
  await http.close();
  await app.close();
}
