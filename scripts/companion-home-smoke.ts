import { chromium, expect } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Application } from '../apps/server/application.ts';
import { serve } from '../apps/server/http.ts';
import { internal } from '../packages/kernel/registry.ts';
import { profileSchema } from '../packages/contracts/index.ts';
import { seedProfile } from './inference-fixture.ts';
const runtime = await mkdtemp(join(tmpdir(), 'echo-overview-')),
  project = resolve('.');
const app = await Application.create({ runtime, project });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const http = await serve(app, { webRoot: join(project, 'dist/web') });
try {
  for (const id of ['one', 'two'])
    seedProfile(
      app,
      profileSchema.parse({
        id,
        name: 'Demo ' + id,
        kind: 'api',
        endpoint: 'http://127.0.0.1:1/v1',
        model: 'offline-' + id,
      }),
    );
  await app.registry.call(
    'characters.examples.create',
    { profileId: 'one', requestId: 'pair', pairOnly: true },
    internal,
  );
  await app.plugins.enable('agenda');
  const page = await browser.newPage({ viewport: { width: 1180, height: 790 } });
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const go = (param: string) =>
    page.goto('http://127.0.0.1:' + http.port + '/?' + param + '#token=' + http.token);
  await go('');
  await expect(page.locator('.echo-home')).toBeVisible();
  await expect(page.locator('.home-companions')).toContainText('Aria');
  await page.screenshot({ path: 'test-results/new-home.png' });
  // An old saved tab must not bring back the split between scheduled and delegated jobs.
  await page.evaluate(() => sessionStorage.setItem('echo.task-view.example-aria',
    JSON.stringify({ view: 'automation', history: false, filter: '' })));
  await go('persona=example-aria&page=automation');
  const tasks = page.locator('.task-workspace');
  await expect(tasks.getByRole('tab', { name: '全部', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(tasks.getByRole('tab', { name: /^(自动化|子任务)$/ })).toHaveCount(0);
  await tasks.getByRole('tab', { name: '历史任务', exact: true }).click();
  await expect(tasks.getByRole('tab', { name: '历史任务', exact: true })).toHaveAttribute('aria-selected', 'true');
  await tasks.getByRole('tab', { name: '进行中', exact: true }).click();
  await page.locator('.sidebar [data-section="automation"]').click();
  await expect(page.locator('.task-hub')).toBeVisible();
  await go('window=settings&page=advanced');
  await expect(page.locator('.sidebar .nav-group-label')).toHaveCount(0);
  await expect(page.getByRole('combobox',{name:'模型连接方式'})).toBeVisible();
  await page.getByRole('tab',{name:'应用工具',exact:true}).click();
  const tools=page.locator('.role-tool-grant');
  await expect(tools.first()).toBeVisible();
  await expect(tools.first().locator('select')).toHaveCount(1);
  await go('window=settings&page=resources');
  const choice = page.getByLabel('默认对话模型', { exact: true });
  await choice.selectOption('two');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await expect.poll(() => app.store.get<any>('routes', {})['core.chat']).toBe('two');
  await expect(page.getByText('编辑服务', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/new-resources.png' });
  await page.getByText('编辑服务', { exact: true }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.topbar-actions button')).toHaveCount(0);
  await go('window=settings&page=plugin-models');
  await expect(page.getByRole('heading',{name:'插件模型',exact:true})).toBeVisible();
  await expect(page.getByLabel('默认对话模型')).toHaveCount(0);
  await expect(page.locator('.resource-service').filter({hasText:'Demo one'})).toHaveCount(0);
  await page.screenshot({path:'test-results/plugin-models-263.png'});
  await go('window=settings&page=workers');
  await expect(page.locator('.worker-directory')).toBeVisible();
  await app.plugins.enable('worker-acp');
  await app.router.inference.refresh();
  await go('window=settings&page=workers');
  await expect(page.locator('.worker-directory')).toBeVisible();
  const installed=app.router.inference.adapter('worker-agy.provider').launchPresets?.[0];
  if(installed){
    await page.getByRole('button',{name:'接入工作端',exact:true}).click();
    await page.locator('.confirm-dialog').getByRole('button',{name:'接入并自动启动',exact:true}).click();
    await expect(page.locator('.worker-directory')).toContainText('工作端默认模型');
    await expect(page.locator('.worker-directory')).toContainText('已允许自动启动');
    const worker=app.router.profiles().find(row=>'kind' in row&&row.kind==='agy')!;
    expect(worker.eligibility.conversation).toBe(false);
    expect(worker.eligibility.tasks).toContain('review.generate');
  }
  await page.screenshot({path:'test-results/workers-263.png'});
  for (const name of ['Codex 工作端','DeepSeek 工作端','Antigravity 工作端','自定义工作端'])
    await expect(page.locator('.worker-directory')).toContainText(name);
  await page.locator('.worker-directory-row').filter({hasText:'DeepSeek 工作端'}).getByRole('button',{name:'配置工作端'}).click();
  await expect(page.getByRole('button', { name: '保存服务', exact: true })).toBeVisible();
  // A custom host is only launched after the user explicitly requests its catalog.
  seedProfile(app,profileSchema.parse({id:'fixture-worker',name:'Sample ACP',kind:'acp',
    command:process.execPath,model:'default'}));
  const host=app.router.backends.get('acp')!;
  const originalPolicy=app.store.document<any>('character-settings.delegation','example-aria')??{};
  app.store.put('character-settings.delegation','example-aria',{...originalPolicy,selectionMode:'fixed',
    fixedProfileId:'one',allowedProfileIds:['one','fixture-worker']});
  for(let n=0;n<3;n++){
    const id='old-case-'+n, createdAt=new Date().toISOString();
    app.store.saveConversation({id,kind:'worker',title:'private task body '+n,personaId:'example-aria',injection:true,review:false,createdAt});
    app.store.saveBinding({conversationId:id,profileId:'fixture-worker',epoch:1,state:'active'});
    app.store.put('work-sessions',id,{id,personaId:'example-aria',conversationId:id,origin:{type:'delegation',id},state:'idle',updatedAt:createdAt});
    app.store.put('delegated-tasks',id,{id,personaId:'example-aria',workerConversationId:id,profileId:'fixture-worker',
      goal:'private task body '+n,template:{},state:'completed',acceptanceStatus:'accepted',lifetime:'once',updatedAt:createdAt,createdAt});
  }
  const list=host.listModels;
  const probes:string[]=[];
  host.listModels=async p=>{
    probes.push(p.model);
    return [{id:'example',label:'Example Model',reasoning:{source:'host',levels:['low','high']}}];
  };
  await page.reload();
  const workerRow=page.locator('.worker-directory-detail').filter({hasText:'Sample ACP'});
  await expect(workerRow).toContainText('尚未设置启动方式');
  const launchButton=workerRow.getByRole('button',{name:'允许自动启动',exact:true});
  await launchButton.click();
  await page.locator('.confirm-dialog').getByRole('button',{name:'取消'}).click();
  await expect(workerRow).toContainText('尚未设置启动方式');
  await launchButton.click();
  await page.locator('.confirm-dialog').getByRole('button',{name:'允许自动启动',exact:true}).click();
  await expect(workerRow).toContainText('已允许自动启动');
  await page.reload();
  await expect(workerRow).toContainText('已允许自动启动');
  await workerRow.getByRole('button',{name:'仅手动启动',exact:true}).click();
  await page.locator('.confirm-dialog').getByRole('button',{name:'仅手动启动',exact:true}).click();
  await expect(workerRow).toContainText('仅手动启动');
  await workerRow.getByRole('button',{name:/更换模型/}).click();
  const workerModel=page.getByLabel('工作端模型',{exact:true});
  await expect(workerModel).toHaveValue('default');
  await page.getByRole('button',{name:'读取工作端模型'}).click();
  await expect(workerModel.locator('option')).toHaveCount(2);
  expect(probes).toEqual(['']);
  await workerModel.selectOption('example');
  await page.getByRole('button',{name:'读取此模型的思考档位'}).click();
  const effort=page.getByLabel('默认思考强度',{exact:true});
  await effort.selectOption('high');
  expect(probes).toEqual(['','example']);
  await page.getByRole('button',{name:'保存模型',exact:true}).click();
  await expect.poll(()=>app.router.profile('fixture-worker').reasoning).toBe('high');
  await page.reload();
  await workerRow.getByRole('button',{name:/更换模型/}).click();
  await expect(workerModel).toHaveValue('example');
  await expect(effort).toHaveValue('high');
  expect(probes).toEqual(['','example']);
  host.listModels=list;
  await expect(page.locator('.model-dialog')).not.toContainText('private task body');
  await page.getByRole('button',{name:'删除模型',exact:true}).click();
  const confirmRemoval=page.locator('.confirm-dialog');
  await expect(confirmRemoval).toContainText('Aria');
  await expect(confirmRemoval).not.toContainText('private task body');
  await confirmRemoval.getByRole('button',{name:'取消',exact:true}).click();
  expect(app.store.binding('old-case-1')?.profileId).toBe('fixture-worker');
  await page.getByRole('button',{name:'删除模型',exact:true}).click();
  await confirmRemoval.getByRole('button',{name:'删除模型',exact:true}).click();
  await expect(page.locator('.model-dialog')).toHaveCount(0);
  expect(app.store.document('profiles','fixture-worker')).toBeUndefined();
  expect(app.store.binding('old-case-1')).toBeUndefined();
  expect(app.store.conversation('old-case-1')).toBeTruthy();
  await go('window=settings&page=advanced');
  await expect(page.getByText(/网络代理/).last()).toBeVisible();
  await go('persona=example-aria');
  await page.getByRole('button', { name: '配置伙伴' }).click();
  const quick=page.getByRole('dialog',{name:'伙伴偏好'});
  await expect(quick).toBeVisible();
  await quick.getByRole('button',{name:'全部伙伴设置'}).click();
  await expect(page.locator('.role-editor-nav').getByRole('button',{name:'模型与权限'})).toBeVisible();
  const nav=page.locator('.role-editor-nav');
  await expect(nav).toContainText('自动化任务');
  const toggle=nav.getByRole('button',{name:'高级设置',exact:true});
  await expect(toggle).toHaveCount(0);
  await nav.getByRole('button',{name:'模型与权限',exact:true}).click();
  await expect(nav.getByRole('button',{name:'自动化任务',exact:true})).toBeVisible();
  await expect(page.getByLabel('主会话模型',{exact:true})).toBeVisible();
  await nav.getByRole('searchbox').fill('工作目录与文件权限');
  await nav.getByRole('button',{name:'工作目录与文件权限'}).click();
  await expect(nav.getByRole('button',{name:'模型与权限'})).toHaveAttribute('aria-current','page');
  await page.screenshot({ path: 'test-results/new-partner.png' });
  await page.getByRole('button', { name: '自动化任务', exact: true }).last().click();
  await page.getByText('新建任务', { exact: true }).click();
  await expect(page.locator('.task-type-grid')).toContainText('实时观察');
  await page.locator('.task-type-grid button').filter({hasText:'实时观察'}).click();
  await expect(page.locator('.task-configuration')).toBeVisible();
  await expect(page.getByLabel('视觉模型',{exact:true})).toBeVisible();
  await page.getByLabel('用独立会话分析观察结果',{exact:false}).first().check();
  await expect(page.getByLabel('分析模型',{exact:true})).toBeVisible();
  await page.getByRole('searchbox',{name:'查找任务选项'}).fill('采集边框');
  await expect(page.getByRole('checkbox',{name:/显示采集边框/})).toBeVisible();
  await expect(page.locator('.role-tool-grant')).toHaveCount(0);
  await page.setViewportSize({ width: 830, height: 620 });
  await go('page=home');
  await expect(page.locator('.echo-home')).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  expect(problems).toEqual([]);
  console.log('Home, model selection, settings, task registration and narrow layout passed.');
} finally {
  await browser.close();
  await http.close();
  await app.close();
}
