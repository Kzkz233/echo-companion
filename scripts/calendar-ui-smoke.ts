import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium,expect } from '@playwright/test';
import { Application } from '../apps/server/application.ts';
import { serve } from '../apps/server/http.ts';
import { localDay } from '../packages/kernel/time.ts';
import { holdAndDrag } from './agenda-drag-steps.ts';
const project = resolve(import.meta.dirname, '..'),
  root = join(tmpdir(), 'EchoTests');
await mkdir(root, { recursive: true });
const runtime = await mkdtemp(join(root, 'calendar-ui-')),
  app = await Application.create({
    runtime,
    project,
    plugins: ['agenda'],
  });
const today = localDay(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone),
  tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
const item = app.agenda.save({
  title: 'Movable fixture',
  date: today,
});
const http = await serve(app, { webRoot: join(project, 'dist/web') }),
  browser = await chromium.launch({ channel: 'msedge', headless: true }),
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(12000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.goto(`http://127.0.0.1:${http.port}/?page=agenda#token=${http.token}`);
  await page.getByRole('heading', { name: '日程', exact: true }).waitFor();
  await page.locator('.day-plans').getByRole('button',{name:'Movable fixture',exact:true}).waitFor();
  await page.getByRole('button',{name:'展开日程',exact:true}).click();
  const target = page
    .locator('.calendar-day')
    .filter({ has: page.locator('time[datetime="' + tomorrow + '"]') });
  await holdAndDrag(
    page,
    page.getByRole('button', { name: 'Movable fixture', exact: true }),
    target,
  );
  await page.getByRole('button', { name: '撤销改期', exact: true }).waitFor();
  assert.equal(app.store.document<any>('agenda', item.id).date, tomorrow);
  await page.getByRole('button', { name: '撤销改期', exact: true }).click();
  await page.getByRole('button', { name: 'Movable fixture', exact: true }).waitFor();
  assert.equal(app.store.document<any>('agenda', item.id).date, today);
  // A DOM modal cannot cover the Windows Snap child HWND. Verify the native
  // registration itself, including nested confirmation and a cancelled edit.
  await page.addInitScript({content:`
    window.__ECHO_WINDOW_CHROME__ = true;
    const currentWindow = {label:'main'};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener(){}};
    let handler = 0;
    window.__TAURI_INTERNALS__ = {
      metadata:{currentWindow,currentWebview:currentWindow},
      transformCallback:()=>++handler,
      unregisterCallback(){},
      async invoke(method,args){
        if(method==='connection')return JSON.parse(sessionStorage.getItem('echo.connection'));
        if(method==='plugin:window|is_maximized')return false;
        if(method==='window_chrome_update'){window.lastSnap=args.bounds;return true}
        if(method==='plugin:event|listen')return ++handler;
        return null;
      }
    };
  `});
  await page.reload();
  const snapWidth=()=>page.evaluate(()=>(window as any).lastSnap?.width??0);
  await expect.poll(snapWidth).toBeGreaterThan(0);
  await page.getByRole('button',{name:'新建日程'}).click();
  await expect.poll(snapWidth).toBe(0);
  await page.locator('.event-sheet .field input').first().fill('A draft');
  await page.keyboard.press('Escape');
  const nested=page.locator('.confirm-dialog[open]');
  await expect(nested).toBeVisible();
  await nested.getByRole('button',{name:'取消'}).click();
  await expect(nested).toHaveCount(0);
  await expect(page.locator('.event-sheet')).toBeVisible();
  expect(await snapWidth()).toBe(0);
  await page.keyboard.press('Escape');
  await nested.getByRole('button',{name:'放弃修改并离开'}).click();
  await expect.poll(snapWidth).toBeGreaterThan(0);
  assert.deepEqual(errors, []);
  const report = {
    calendarDrag: true,
    undo: true,
    modalSnapGuard: true,
    errors: 0,
  };
  await writeFile(join(project, 'test-results/calendar-ui.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  await page.screenshot({ path: join(project, 'test-results/calendar-ui-failure.png') });
  throw error;
} finally {
  await browser.close();
  await http.close();
  await app.close();
}
