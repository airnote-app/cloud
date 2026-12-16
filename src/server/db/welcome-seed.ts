import type { Locale } from '../../shared/locales.js';
import type { UserRole } from '../../shared/types.js';
import type { SqlDb } from '../adapters/db/types.js';
import { defaultContentCodec } from '../security/content-codec.js';
import { generateId } from '../security/crypto.js';

export const WELCOME_NOTEBOOK_NAME = '我的笔记本';
export const WELCOME_SECTION_NAME = '快速上手';
export const WELCOME_PAGE_TITLE = '欢迎使用 AirNote Cloud 版';

interface WelcomeCopy {
  notebookName: string;
  sectionName: string;
  pageTitle: string;
  headingText: string;
  introText: string;
  tipText: string;
  task1Text: string;
  task2Text: string;
  thirdTaskAdmin: string;
  thirdTaskUser: string;
}

const WELCOME_COPY: Record<Locale, WelcomeCopy> = {
  'zh-CN': {
    notebookName: WELCOME_NOTEBOOK_NAME,
    sectionName: WELCOME_SECTION_NAME,
    pageTitle: WELCOME_PAGE_TITLE,
    headingText: '轻盈、私密、多端同步的云端记事本',
    introText:
      '您的所有笔记、图片附件与全文索引均严格隔离保存于本私有实例，仅本人可见，支持桌面端与移动端实时同步写作。',
    tipText:
      '小技巧：输入 "/" 唤出斜杠命令菜单；按 ⌘K / Ctrl+K 毫秒级全文检索；右上角支持一键复制内容或导出 Markdown 文档。',
    task1Text: '三级结构：笔记本 → 分区 → 页面与子页面',
    task2Text: '在「设置 → 密码与 2FA」中开启双因素动态验证码保护账号',
    thirdTaskAdmin:
      '在「设置 → 用户管理」中邀请成员，或前往「设置 → 导入/导出」备份 .airnote 数据包',
    thirdTaskUser:
      '在「设置 → 外观设置」中自由切换「冰晶晨露 / 星钻夜幕」主题与光效',
  },
  en: {
    notebookName: 'My Notebook',
    sectionName: 'Quick Start',
    pageTitle: 'Welcome to AirNote Cloud',
    headingText: 'A light, private, multi-device cloud notebook',
    introText:
      'All your notes, image attachments, and full-text search indexes stay strictly isolated on this self-hosted instance—visible only to you, with real-time sync across desktop and mobile.',
    tipText:
      'Tip: Type "/" to open the slash menu, press ⌘K / Ctrl+K for instant full-text search, or use the top-right actions to copy or export Markdown.',
    task1Text: 'Three-level hierarchy: Notebooks → Sections → Pages & subpages',
    task2Text: 'Enable two-factor authentication (2FA) in Settings → Password & 2FA',
    thirdTaskAdmin:
      'Invite members in Settings → Users, or back up your .airnote archive in Settings → Import / Export',
    thirdTaskUser:
      'Switch between Light and Dark themes or adjust glow effects in Settings → Appearance',
  },
};

/**
 * 为新创建的用户初始化欢迎笔记本、分区与欢迎页。
 * 使用 db.transaction()（嵌套时等价于 SAVEPOINT），支持在已有事务内或独立调用；若该用户已有笔记本则幂等跳过。
 */
export function seedWelcomeWorkspaceForUser(
  db: SqlDb,
  userId: string,
  role: UserRole = 'user',
  now = Date.now(),
  locale: Locale = 'zh-CN',
): void {
  const existing = db
    .prepare('SELECT 1 FROM notebooks WHERE user_id = ? LIMIT 1')
    .get(userId);
  if (existing) return;

  const copy = WELCOME_COPY[locale] ?? WELCOME_COPY['zh-CN'];
  const nbId = generateId();
  const secId = generateId();
  const pageId = generateId();

  const thirdTaskText = role === 'admin' ? copy.thirdTaskAdmin : copy.thirdTaskUser;

  const welcomeJson = JSON.stringify({
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: copy.headingText }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: copy.introText }],
      },
      {
        type: 'callout',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: copy.tipText }],
          },
        ],
      },
      {
        type: 'taskList',
        content: [
          {
            type: 'taskItem',
            attrs: { checked: true },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: copy.task1Text }] }],
          },
          {
            type: 'taskItem',
            attrs: { checked: false },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: copy.task2Text }] }],
          },
          {
            type: 'taskItem',
            attrs: { checked: false },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: thirdTaskText }] }],
          },
        ],
      },
    ],
  });

  const welcomeText = [
    copy.headingText,
    copy.introText,
    copy.tipText,
    copy.task1Text,
    copy.task2Text,
    thirdTaskText,
  ].join('\n');
  const encoded = defaultContentCodec.encode(welcomeJson, welcomeText);

  db.transaction(() => {
    db.prepare(
      `INSERT INTO notebooks (id, user_id, name, icon, color, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(nbId, userId, copy.notebookName, '💎', '#6366F1', now, now);

    db.prepare(
      `INSERT INTO sections (id, user_id, notebook_id, name, color, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(secId, userId, nbId, copy.sectionName, '#06B6D4', now, now);

    db.prepare(
      `INSERT INTO pages (
         id, user_id, section_id, parent_page_id, title,
         content_json, content_text, encryption_ver,
         is_pinned, is_deleted, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 1, 0, 0, ?, ?)`,
    ).run(
      pageId,
      userId,
      secId,
      copy.pageTitle,
      encoded.contentJson,
      encoded.contentText,
      encoded.encryptionVer,
      now,
      now,
    );

    db.prepare(
      'INSERT INTO pages_fts (page_id, user_id, title, content_text) VALUES (?, ?, ?, ?)',
    ).run(pageId, userId, copy.pageTitle, welcomeText);
  });
}
