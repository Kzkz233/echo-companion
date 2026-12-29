export type View = { id: string; text: string };
export type Section = { id: string; text: string; icon: string; group: string; views: View[] };
export const sections: Section[] = [
  {id:'home',text:'今天',icon:'home',group:'个人空间',views:[{id:'home',text:'今天'}]},
  {
    id: 'chat',
    text: '会话工作台',
    icon: 'chat',
    group: '交流与陪伴',
    views: [{ id: 'chat', text: '会话工作台' }],
  },
  {
    id: 'personas',
    text: '我的伙伴',
    icon: 'personas',
    group: '交流与陪伴',
    views: [
      { id: 'personas', text: '伙伴列表' },
      { id: 'character', text: '聊天' },
      { id: 'character-session', text: '后台工作会话' },
      { id: 'character-wizard', text: '伙伴配置' },
      { id: 'persona-settings', text: '伙伴设定' },
      { id: 'memory', text: '记忆与资料' },
      { id: 'reflections', text: '伙伴关切' },
      { id: 'avatar', text: '桌宠展示' },
      { id: 'chatstick', text: '聊天表情' },
      { id: 'delegation', text: '任务委派' },
      { id: 'channels', text: '会话通道' },
    ],
  },
  {
    id: 'groups',
    text: '群聊',
    icon: 'chat',
    group: '交流与陪伴',
    views: [{ id: 'groups', text: '群聊' }],
  },
  {
    id: 'automation',
    text: '任务',
    icon: 'scheduler',
    group: '个人空间',
    views: [
      { id: 'task-hub', text: '任务总览' },
      { id: 'automation', text: '自动化管理' },
      { id: 'care', text: '主动交流' },
      { id: 'observation', text: '实时观察' },
      { id: 'review', text: '记忆整理' },
      { id: 'scheduler', text: '调度记录' },
    ],
  },
  {
    id: 'knowledge',
    text: '知识库',
    icon: 'knowledge',
    group: '个人空间',
    views: [{ id: 'knowledge', text: '个人知识库' }],
  },
  {
    id: 'agenda',
    text: '日程',
    icon: 'agenda',
    group: '个人空间',
    views: [{ id: 'agenda', text: '日历与提醒' }],
  },
  {
    id: 'mail',
    text: '邮箱',
    icon: 'mail',
    group: '个人空间',
    views: [{ id: 'mail', text: '邮箱' }],
  },
  {
    id: 'activity',
    text: '通知中心',
    icon: 'notifications',
    group: '个人空间',
    views: [
      { id: 'approvals', text: '待处理' },
      { id: 'notifications', text: '通知' },
      { id: 'approval-history', text: '处理记录' },
    ],
  },
  { id: 'general', text: '常规', icon: 'settings', group: '设置', views: [{ id: 'general', text: '常规' }] },
  {id:'appearance',text:'外观与语言',icon:'assets',group:'设置',views:[{id:'appearance',text:'外观与语言'}]},
  {id:'chat-options',text:'聊天与通知',icon:'chat',group:'设置',views:[{id:'chat-options',text:'聊天与通知'}]},
  {id:'resources',text:'应用模型',icon:'backends',group:'设置',views:[{id:'resources',text:'应用模型'}]},
  {id:'workers',text:'工作端',icon:'delegation',group:'设置',views:[{id:'workers',text:'工作端'}]},
  {
    id: 'plugins',
    text: '扩展',
    icon: 'plugins',
    group: '设置',
    views: [
      { id: 'plugins', text: '组件与插件' },
      { id: 'plugin-models', text: '插件模型' },
      { id: 'external-tools', text: '外部 MCP' },
    ],
  },
  {
    id: 'system',
    text: '数据与存储',
    icon: 'diagnostics',
    group: '设置',
    views: [
      { id: 'storage', text: '存储位置' },
      { id: 'backup', text: '备份与恢复' },
    ],
  },
  {
    id: 'advanced', text: '高级设置', icon: 'settings', group: '设置',
    views: [
      { id: 'advanced', text: '网络代理' },
      { id: 'application-tools', text: '应用工具' },
      { id: 'app-access', text: '应用访问' },
      { id: 'diagnostics', text: '运行诊断' },
    ],
  },
  {id:'about',text:'关于 Echo',icon:'info',group:'设置',views:[{id:'updates',text:'版本与更新'}]},
];
export const coreViews = new Set([
  'chat',
  'character-session',
  'automation',
  'general','chat-options','storage',
  'appearance',
  'resources','plugin-models','workers','home','advanced','application-tools','app-access','task-hub',
  'external-tools',
  'plugins',
  'diagnostics',
  'approvals', 'approval-history',
  'updates',
]);
export function navigationSections(pages: FrontendPageEntry[] = []): Section[] {
  const result = sections.map((section) => ({ ...section, views: [...section.views] }));
  for (const page of pages) {
    if (page.placement === 'plugin-settings') continue;
    const parents =
      page.placement === 'settings'
        ? settingsSections
        : page.placement === 'character'
          ? new Set(['personas'])
          : workspaceSections;
    const parent = page.section === 'connections' ? 'resources' : page.section;
    let section =
      parent && parents.has(parent)
        ? result.find((item) => item.id === parent)
        : undefined;
    if (!section) {
      const id = 'extension-' + page.placement + '-' + page.owner;
      section = result.find((item) => item.id === id);
      if (!section) {
        section = {
          id,
          text: page.ownerName,
          icon: 'plugins',
          group:
            page.placement === 'settings'
              ? '设置'
              : page.placement === 'character'
                ? '交流与陪伴'
                : '个人空间',
          views: [],
        };
        result.push(section);
      }
    }
    section.views.push({ id: page.id, text: page.title });
  }
  return result;
}
export const viewSection = (page: string, pages: FrontendPageEntry[] = []) =>
  navigationSections(pages).find((s) => s.views.some((v) => v.id === page));
export const workspaceSections = new Set(['automation', 'knowledge', 'agenda', 'mail', 'activity']);
export const settingsSections = new Set(['general', 'appearance', 'plugins', 'system','workers','resources','chat-options','advanced','about']);
export const isSettingsPage = (page: string, pages: FrontendPageEntry[] = []) =>
  (['settings', 'plugin-settings'].includes(
    pages.find((item) => item.id === page)?.placement ?? '',
  ) ||
    settingsSections.has(viewSection(page)?.id ?? '')) &&
  page !== 'channels';
export const isWorkspacePage = (page: string, pages: FrontendPageEntry[] = []) =>
  pages.find((item) => item.id === page)?.placement === 'workspace' ||
  workspaceSections.has(viewSection(page)?.id ?? '');

// Automation can be a role child or an application page. Explicit route context
// wins; a registered plugin's placement is authoritative for its own pages.
export function workspaceScopeFor(
  page: string,
  pages: FrontendPageEntry[],
  current: boolean,
  context?: { workspace?: boolean; roleId?: string | null },
) {
  const placement = pages.find((item) => item.id === page)?.placement;
  if (placement) return placement !== 'character';
  const roleChild =
    sections.find((section) => section.id === 'personas')!.views.some((view) => view.id === page) ||
    ['automation', 'care', 'review', 'observation'].includes(page);
  if (isWorkspacePage(page, pages) && !roleChild) return true;
  if (context?.roleId && roleChild) return false;
  if (context?.workspace !== undefined) return context.workspace;
  return isWorkspacePage(page, pages) ? current : false;
}
export function initialWorkspaceScope(search: string) {
  const params = new URLSearchParams(search),
    page = params.get('page') ?? 'character';
  return workspaceScopeFor(page, [], isWorkspacePage(page), {
    roleId: params.has('workspace') ? undefined : (params.get('persona') ?? undefined),
    ...(params.has('workspace') ? { workspace: params.get('workspace') === 'true' } : {}),
  });
}

export type WorkbenchScope = 'role' | 'workspace' | 'settings' | 'group' | 'application';
export type WorkbenchLocation = {
  page: string;
  scope: WorkbenchScope;
  sectionId?: string;
  personaId?: string;
  presentation?: 'conversation' | 'editor' | 'embedded';
};

/** Resolve scope once for both parent chrome and the content outlet. */
export function workbenchLocation(
  page: string,
  pages: FrontendPageEntry[] = [],
  current?: WorkbenchLocation,
  context?: { workspace?: boolean; roleId?: string | null },
): WorkbenchLocation {
  if(page==='executors')page='workers';
  if(page==='backends')page='resources';
  if(page==='mcp-clients')page='plugins';
  const registered = pages.find((item) => item.id === page);
  let scope: WorkbenchScope;
  if (registered)
    scope =
      registered.placement === 'character'
        ? 'role'
        : registered.placement === 'workspace'
          ? 'workspace'
          : 'settings';
  else if (page === 'character-wizard') scope = 'role';
  else if (page === 'personas') scope = 'application';
  else if (page === 'groups') scope = 'group';
  else if (page === 'chat'||page==='home') scope = 'application';
  else if (isSettingsPage(page, pages)) scope = 'settings';
  else if (!viewSection(page, pages)) scope = current?.scope ?? 'workspace';
  else
    scope = workspaceScopeFor(page, pages, current?.scope === 'workspace', context)
      ? 'workspace'
      : 'role';
  const personaId = context?.roleId === null ? undefined : (context?.roleId ?? current?.personaId);
  return {
    page,
    scope,
    ...(scope === 'role' && personaId ? { personaId } : {}),
    ...(page === 'character-wizard'
      ? { presentation: 'editor' as const }
      : ['chat', 'character', 'character-session'].includes(page)
        ? { presentation: 'conversation' as const }
        : registered?.view.type === 'webview' && registered.view.frameless
          ? { presentation: 'embedded' as const }
          : {}),
    sectionId: scope === 'role' ? 'personas' : (viewSection(page, pages)?.id ?? current?.sectionId),
  };
}

export function initialWorkbenchLocation(search: string): WorkbenchLocation {
  const params = new URLSearchParams(search);
  const page =
    params.get('page') ?? (params.get('window') === 'settings' ? 'general' : params.has('persona')?'character':'home');
  return workbenchLocation(
    page,
    [],
    { page, scope: initialWorkspaceScope(search) ? 'workspace' : 'role' },
    {
      roleId: params.has('workspace') ? undefined : (params.get('persona') ?? undefined),
      ...(params.has('workspace') ? { workspace: params.get('workspace') === 'true' } : {}),
    },
  );
}
import type { FrontendPageEntry } from '../../../packages/contracts/frontend.ts';
