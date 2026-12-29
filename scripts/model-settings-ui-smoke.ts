import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, expect } from '@playwright/test';
import { Application } from '../apps/server/application.ts';
import { serve } from '../apps/server/http.ts';
import { internal } from '../packages/kernel/registry.ts';
import { PiBackend } from '../packages/backends/pi.ts';
import { listenBrowserHttp } from '../packages/kernel/http-listener.ts';

const project = resolve(import.meta.dirname, '..');
const runtime = await mkdtemp(join(tmpdir(), 'Echo-model-settings-'));
const bodies: any[] = [];
let directoryAvailable = true;
const upstream = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    if (!directoryAvailable) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'Fixture does not list models' }));
      return;
    }
    res.end(JSON.stringify({ data: [{ id: 'synthetic' }] }));
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  bodies.push(JSON.parse(body));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(
    'data: ' +
      JSON.stringify({
        id: 'synthetic',
        model: 'synthetic',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'Synthetic result' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
      }) +
      '\n\ndata: [DONE]\n\n',
  );
});
await listenBrowserHttp(upstream);
const app = await Application.create({ runtime, project });
await app.router.inference.saveConnection({
  id: 'fixture',
  name: 'Synthetic service',
  adapterId: 'core.api',
  deployment: 'local',
  config: { endpoint: `http://127.0.0.1:${(upstream.address() as any).port}/v1` },
});
await app.router.inference.saveModel({
  id: 'fixture',
  name: 'Synthetic model',
  connectionId: 'fixture',
  model: 'synthetic',
});
await app.registry.call('characters.examples.create',{profileId:'fixture',requestId:'starter-demo',pairOnly:true},internal);
const original = app.store.document<any>('characters','example-aria');
// Reproduce editing request settings while an earlier run awaits reconciliation.
app.store.saveConversation({ id: 'pending', personaId: 'fixture', title: 'Synthetic',
  injection: false, review: false, createdAt: new Date().toISOString() });
app.store.createRun({ id: 'pending', requestId: 'pending', conversationId: 'pending', profileId: 'fixture',
  epoch: 1, state: 'unknown', source: 'human', input: 'Synthetic', createdAt: new Date().toISOString(), meta: {} });
const http = await serve(app, { webRoot: join(project, 'dist/web') });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));
const openFixtureService = async () => {
  await page.getByRole('button',{name:'配置伙伴',exact:true}).click();
  await page.locator('.role-editor-nav').getByRole('button',{name:'模型与权限'}).click();
  await advanced();
};
const advanced=async()=>{
  await page.getByRole('button',{name:'主会话模型 · 模型详情',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'高级设置'}).click();
};
const save=async()=>{
  await page.getByRole('button',{name:'保存模型',exact:true}).click();
  await expect(page.locator('.confirm-dialog')).toContainText('Aria');
  await expect(page.locator('.confirm-dialog')).toContainText('Coda');
  await page.locator('.confirm-dialog').getByRole('button',{name:'确认',exact:true}).click();
};
try {
  await page.goto('http://127.0.0.1:'+http.port+'/?persona=example-aria#token='+http.token);
  await page.getByRole('button',{name:'配置伙伴',exact:true}).click();
  await page.locator('.role-editor-nav').getByRole('button',{name:'模型与权限'}).click();
  const primary=page.getByLabel('主会话模型',{exact:true});
  await mkdir(join(project,'test-results'),{recursive:true});
  await page.screenshot({path:join(project,'test-results','companion-model-row.png')});
  await primary.selectOption(':connect');
  const adding=page.getByRole('dialog');
  await expect(adding.locator('input[type=password]')).toHaveCount(0);
  await adding.getByRole('button',{name:'读取模型列表'}).click();
  await adding.getByLabel('选择模型',{exact:true}).selectOption(':manual');
  await adding.getByLabel('模型 ID',{exact:true}).fill('second-model');
  await page.screenshot({path:join(project,'test-results','companion-model-add.png')});
  await adding.getByRole('button',{name:'使用此模型',exact:true}).click();
  await expect(adding).toHaveCount(0);
  assert.notEqual(await primary.inputValue(),'fixture');
  assert.equal(app.store.binding(original.mainConversationId)?.profileId,'fixture');
  assert.equal(app.store.binding('main-example-coda')?.profileId,'fixture');
  await primary.selectOption('fixture');
  await advanced();
  await page.getByText('生成参数', { exact: true }).click();
  await page.getByText('高级生成限制', { exact: true }).click();
  await expect(page.locator('.model-dialog').getByText('上游未提供思考能力元数据', { exact: true }).first()).toBeVisible();
  await page.getByLabel('API 思考参数格式', { exact: true }).selectOption('effort');
  const declaration = page.getByRole('group', { name: '手动声明支持的思考级别', exact: true });
  await declaration.getByRole('checkbox', { name: 'low', exact: true }).check();
  await declaration.getByRole('checkbox', { name: 'high', exact: true }).check();
  await page.getByLabel('默认思考强度', { exact: true }).selectOption('high');
  await page.getByLabel('单次最大输出 token', { exact: true }).fill('128000');
  await page.getByLabel('模型上下文窗口（tokens，可选）', { exact: true }).fill('512000');
  await save();
  await expect.poll(() => app.router.profile('fixture').maxOutputTokens).toBe(128000);
  const saved = app.router.profile('fixture');
  assert.equal(saved.reasoning, 'high');
  assert.deepEqual(saved.reasoningSupport?.levels, ['low', 'high']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await openFixtureService();
  await page.getByText('生成参数', { exact: true }).click();
  await expect(page.getByLabel('默认思考强度', { exact: true })).toHaveValue('high');
  await page.getByText('高级生成限制', { exact: true }).click();
  await expect(page.getByLabel('单次最大输出 token', { exact: true })).toHaveValue('128000');
  await new PiBackend(app.registry, async () => undefined).generate({
    profile: saved,
    messages: [{ role: 'user', text: 'Synthetic request' }],
    toolPolicy: 'none',
    requestId: 'settings-wire',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].max_tokens, 128000);
  assert.equal(bodies[0].reasoning_effort, 'high');
  const automatic = { ...saved, reasoningStyle: 'auto' as const, reasoningLevels: undefined, reasoningSupport: undefined };
  for (const effort of ['high', 'off'] as const)
    await new PiBackend(app.registry, async () => undefined).generate({ profile: automatic, reasoning: effort,
      messages: [{ role: 'user', text: 'Synthetic request' }], toolPolicy: 'none',
      requestId: 'automatic-' + effort, signal: AbortSignal.timeout(10000) });
  assert.equal(bodies[1].reasoning_effort, 'high');
  assert.equal(bodies[2].reasoning_effort, 'none');
  await page.getByLabel('单次最大输出 token', { exact: true }).fill('');
  await save();
  await expect.poll(() => app.router.inference.models().find(model => model.id === 'fixture')?.maxOutputTokens).toBeUndefined();
  await page.reload();
  await openFixtureService();
  await page.getByText('生成参数', { exact: true }).click();
  await page.getByText('高级生成限制', { exact: true }).click();
  await expect(page.getByLabel('单次最大输出 token', { exact: true })).toHaveValue('');
  await page.getByLabel('单次最大输出 token', { exact: true }).fill('128000');
  await save();
  await expect.poll(() => app.router.profile('fixture').maxOutputTokens).toBe(128000);
  await advanced();
  await page.getByText('生成参数',{exact:true}).click();
  await page.getByText('高级生成限制',{exact:true}).click();
  await page.getByLabel('单次最大输出 token', { exact: true }).fill('63');
  await save();
  await expect(page.locator('.inference-editor .form-actions').getByRole('alert')).toBeVisible();
  assert.equal(app.router.profile('fixture').maxOutputTokens, 128000);
  await page.getByLabel('单次最大输出 token', { exact: true }).fill('127999');
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('.confirm-dialog').getByRole('button',{name:'放弃修改'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await advanced();
  await page.getByText('生成参数', { exact: true }).click();
  await page.getByText('高级生成限制', { exact: true }).click();
  await expect(page.getByLabel('单次最大输出 token', { exact: true })).toHaveValue('128000');
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect(page.getByLabel('默认思考强度', { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
  await mkdir(join(project, 'test-results'), { recursive: true });
  const published = bodies.length;
  await page.getByRole('button', { name: '测试伙伴对话', exact: true }).click();
  await expect(page.getByText('已收到正文 · 本次未验证工具调用', { exact: true })).toBeVisible();
  assert.equal(bodies.length, published + 1);
  assert.equal(bodies.at(-1).model, 'synthetic');
  directoryAvailable = false;
  await page.getByRole('button', { name: '刷新模型列表', exact: true }).click();
  await expect(page.getByLabel('模型 ID', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '测试伙伴对话', exact: true })).toBeEnabled();
  await page.getByLabel('默认思考强度', { exact: true }).selectOption('low');
  await expect(page.getByRole('button', { name: '测试伙伴对话', exact: true })).toBeDisabled();
  await page.getByLabel('默认思考强度', { exact: true }).selectOption('high');
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  await page.goto('http://127.0.0.1:'+http.port+'/?window=settings&page=backends#token='+http.token);
  await expect(page.getByRole('heading',{name:'应用模型'})).toBeVisible();
  const service=page.locator('.resource-service').filter({hasText:'Synthetic service'});
  await expect(service).toContainText('Aria');
  await expect(service).toContainText('Coda');
  await page.screenshot({path:join(project,'test-results','companion-resources.png')});
  await service.getByRole('button',{name:'更新密钥'}).click();
  await expect(page.getByRole('dialog')).toContainText('Aria');
  await expect(page.getByRole('dialog')).toContainText('Coda');
  await page.getByRole('dialog').getByRole('button',{name:'取消'}).click();
  assert.equal(app.router.profile('fixture').apiKeyRef,'');
  const report = {
    unknownMetadataExplained: true,
    manualDraftPreview: true,
    defaultReasoningEditable: true,
    settingsPersistAcrossReload: true,
    savedNavigationClean: true,
    discardedDraftCleared: true,
    saveFailureVisibleAtButton: true,
    pendingRunSettingsEditable: true,
    wireOutputTokens: bodies[0].max_tokens,
    wireReasoning: bodies[0].reasoning_effort,
    automaticReasoningHonored: true,
    automaticOutputPersists: true,
    testsSavedModelDirectly: true,
    unsavedModelCannotBeTested: true,
    manualModelIdVisibleWithoutCatalog: true,
    pageErrors: errors.length,
    realProviderCalls: 0,
  };
  await writeFile(
    join(project, 'test-results/model-settings-ui.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(-4000));
  throw error;
} finally {
  await browser.close();
  await http.close();
  await app.close();
  upstream.closeAllConnections();
  await new Promise<void>((done) => upstream.close(() => done()));
  await rm(runtime, { recursive: true, force: true });
}
