import { groupPageOrder, type PageOrderNode } from '../../shared/page-order.js';
import { MAX_SEARCH_QUERY_LENGTH } from '../../shared/validators.js';
import type { SqlDb } from '../adapters/db/types.js';
import {
  GEM_COLORS,
  type NotebookItem,
  type PageDetail,
  type PageSummary,
  type SectionItem,
} from '../../shared/types.js';
import { defaultContentCodec } from '../security/content-codec.js';
import { generateId } from '../security/crypto.js';

interface NotebookRow {
  id: string;
  user_id: string;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

interface SectionRow {
  id: string;
  user_id: string;
  notebook_id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
  page_count?: number;
}

interface PageRow {
  id: string;
  user_id: string;
  section_id: string;
  notebook_id: string;
  parent_page_id: string | null;
  title: string;
  content_json: string;
  content_text: string;
  encryption_ver: number;
  is_pinned: number;
  is_deleted: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
  section_name?: string;
  section_color?: string;
  notebook_name?: string;
  notebook_icon?: string;
}

interface PageShareRow {
  id: string;
  user_id: string;
  page_id: string;
  token_hash: string;
  token_enc: string;
  password_hash: string | null;
  allow_attachments: number;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface PageMoveTarget {
  sectionId?: string;
  parentPageId: string | null;
  beforeId?: string;
  afterId?: string;
}

export type PageMoveInvalidReason = 'invalid_parent' | 'invalid_anchor';

interface PageMovePlan {
  pageId: string;
  fromSectionId: string;
  toSectionId: string;
  parentPageId: string | null;
  /** Full display order of the target section's live pages after the move */
  order: string[];
  movedPageIds: string[];
}

const EMPTY_DOC_JSON = '{"type":"doc","content":[]}';

function makePreview(contentText: string): string {
  const cleaned = contentText.replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 120);
}

function mapPageSummary(row: PageRow): PageSummary {
  const decoded = defaultContentCodec.decode({
    contentJson: row.content_json,
    contentText: row.content_text,
    encryptionVer: row.encryption_ver,
  });

  return {
    id: row.id,
    sectionId: row.section_id,
    notebookId: row.notebook_id,
    parentPageId: row.parent_page_id,
    title: row.title,
    preview: makePreview(decoded.contentText),
    isPinned: row.is_pinned === 1,
    isDeleted: row.is_deleted === 1,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.section_name !== undefined ? { sectionName: row.section_name } : {}),
    ...(row.section_color !== undefined ? { sectionColor: row.section_color } : {}),
    ...(row.notebook_name !== undefined ? { notebookName: row.notebook_name } : {}),
    ...(row.notebook_icon !== undefined ? { notebookIcon: row.notebook_icon } : {}),
  };
}

function mapPageDetail(row: PageRow): PageDetail {
  const decoded = defaultContentCodec.decode({
    contentJson: row.content_json,
    contentText: row.content_text,
    encryptionVer: row.encryption_ver,
  });

  return {
    ...mapPageSummary(row),
    contentJson: decoded.contentJson,
    contentText: decoded.contentText,
    encryptionVer: row.encryption_ver,
  };
}

/**
 * 强制 user_id 数据隔离层：
 * 所有业务资源（notebooks / sections / pages / attachments / pages_fts）的读写删查
 * 必须通过此隔离上下文绑定当前登录用户的 userId，杜绝跨用户 IDOR 越权。
 */
export class ScopedDatabase {
  constructor(
    private readonly db: SqlDb,
    public readonly userId: string,
  ) {}

  // ==================== FTS5 同步 ====================

  private upsertPageFts(pageId: string, title: string, contentText: string): void {
    this.db
      .prepare('DELETE FROM pages_fts WHERE page_id = ? AND user_id = ?')
      .run(pageId, this.userId);
    this.db
      .prepare('INSERT INTO pages_fts (page_id, user_id, title, content_text) VALUES (?, ?, ?, ?)')
      .run(pageId, this.userId, title, contentText);
  }

  private removePageFts(pageId: string): void {
    this.db
      .prepare('DELETE FROM pages_fts WHERE page_id = ? AND user_id = ?')
      .run(pageId, this.userId);
  }

  // ==================== 笔记本 ====================

  listNotebooks(): NotebookItem[] {
    const nbRows = this.db
      .prepare('SELECT * FROM notebooks WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(this.userId) as unknown as NotebookRow[];

    const secRows = this.db
      .prepare(
        `SELECT s.id, s.notebook_id, s.color,
                (SELECT COUNT(*) FROM pages p WHERE p.section_id = s.id AND p.user_id = ? AND p.is_deleted = 0) AS page_count
         FROM sections s
         WHERE s.user_id = ?
         ORDER BY s.sort_order ASC, s.created_at ASC`,
      )
      .all(this.userId, this.userId) as unknown as Array<{
      id: string;
      notebook_id: string;
      color: string;
      page_count: number;
    }>;

    const statsByNb = new Map<
      string,
      { sectionCount: number; pageCount: number; sectionColors: string[] }
    >();
    for (const s of secRows) {
      const entry = statsByNb.get(s.notebook_id) ?? {
        sectionCount: 0,
        pageCount: 0,
        sectionColors: [],
      };
      entry.sectionCount += 1;
      entry.pageCount += Number(s.page_count || 0);
      if (entry.sectionColors.length < 6) {
        entry.sectionColors.push(s.color);
      }
      statsByNb.set(s.notebook_id, entry);
    }

    return nbRows.map((row) => {
      const st = statsByNb.get(row.id) ?? { sectionCount: 0, pageCount: 0, sectionColors: [] };
      return {
        id: row.id,
        name: row.name,
        icon: row.icon,
        color: row.color,
        sortOrder: row.sort_order,
        sectionCount: st.sectionCount,
        pageCount: st.pageCount,
        sectionColors: st.sectionColors,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  getNotebook(notebookId: string): NotebookItem | undefined {
    const row = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId) as unknown as NotebookRow | undefined;
    if (!row) return undefined;

    const secRows = this.db
      .prepare(
        `SELECT s.color,
                (SELECT COUNT(*) FROM pages p WHERE p.section_id = s.id AND p.user_id = ? AND p.is_deleted = 0) AS page_count
         FROM sections s
         WHERE s.notebook_id = ? AND s.user_id = ?
         ORDER BY s.sort_order ASC, s.created_at ASC`,
      )
      .all(this.userId, notebookId, this.userId) as unknown as Array<{
      color: string;
      page_count: number;
    }>;

    return {
      id: row.id,
      name: row.name,
      icon: row.icon,
      color: row.color,
      sortOrder: row.sort_order,
      sectionCount: secRows.length,
      pageCount: secRows.reduce((acc, s) => acc + Number(s.page_count || 0), 0),
      sectionColors: secRows.slice(0, 6).map((s) => s.color),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createNotebook(input: {
    name: string;
    icon?: string;
    color?: string;
    createDefaultSection?: boolean;
    defaultSectionName?: string;
  }): { notebook: NotebookItem; defaultSection?: SectionItem } {
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), -1) AS max_order FROM notebooks WHERE user_id = ?')
      .get(this.userId) as unknown as { cnt: number; max_order: number };

    const id = generateId();
    const now = Date.now();
    const color = input.color ?? GEM_COLORS[countRow.cnt % GEM_COLORS.length];
    const icon = input.icon ?? '📓';
    const sortOrder = countRow.max_order + 1;

    let defaultSection: SectionItem | undefined;

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO notebooks (id, user_id, name, icon, color, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, this.userId, input.name, icon, color, sortOrder, now, now);

      if (input.createDefaultSection !== false) {
        const secId = generateId();
        const sectionName = input.defaultSectionName?.trim() || '默认分区';
        this.db
          .prepare(
            `INSERT INTO sections (id, user_id, notebook_id, name, color, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          )
          .run(secId, this.userId, id, sectionName, color, now, now);

        defaultSection = {
          id: secId,
          notebookId: id,
          name: sectionName,
          color,
          sortOrder: 0,
          pageCount: 0,
          createdAt: now,
          updatedAt: now,
        };
      }
    });

    const notebook = this.getNotebook(id)!;
    return { notebook, defaultSection };
  }

  updateNotebook(
    notebookId: string,
    patch: { name?: string; icon?: string; color?: string; sortOrder?: number },
  ): NotebookItem | undefined {
    const existing = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId) as unknown as NotebookRow | undefined;
    if (!existing) return undefined;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE notebooks
         SET name = ?, icon = ?, color = ?, sort_order = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.icon ?? existing.icon,
        patch.color ?? existing.color,
        patch.sortOrder ?? existing.sort_order,
        now,
        notebookId,
        this.userId,
      );

    return this.getNotebook(notebookId);
  }

  reorderNotebooks(orderedIds: string[]): void {
    const stmt = this.db.prepare(
      'UPDATE notebooks SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    );
    const now = Date.now();
    this.db.transaction(() => {
      orderedIds.forEach((id, idx) => {
        stmt.run(idx, now, id, this.userId);
      });
    });
  }

  deleteNotebook(notebookId: string): boolean {
    const existing = this.db
      .prepare('SELECT id FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId);
    if (!existing) return false;

    const pageRows = this.db
      .prepare(
        `SELECT p.id FROM pages p
         JOIN sections s ON s.id = p.section_id
         WHERE s.notebook_id = ? AND p.user_id = ?`,
      )
      .all(notebookId, this.userId) as unknown as Array<{ id: string }>;

    this.db.transaction(() => {
      for (const p of pageRows) {
        this.removePageFts(p.id);
        this.removePageShare(p.id);
      }
      this.db
        .prepare('DELETE FROM notebooks WHERE id = ? AND user_id = ?')
        .run(notebookId, this.userId);
    });
    return true;
  }

  // ==================== 分区 ====================

  listSections(notebookId: string): SectionItem[] | undefined {
    const nb = this.db
      .prepare('SELECT id FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId);
    if (!nb) return undefined;

    const rows = this.db
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM pages p WHERE p.section_id = s.id AND p.user_id = ? AND p.is_deleted = 0) AS page_count
         FROM sections s
         WHERE s.notebook_id = ? AND s.user_id = ?
         ORDER BY s.sort_order ASC, s.created_at ASC`,
      )
      .all(this.userId, notebookId, this.userId) as unknown as SectionRow[];

    return rows.map((row) => ({
      id: row.id,
      notebookId: row.notebook_id,
      name: row.name,
      color: row.color,
      sortOrder: row.sort_order,
      pageCount: Number(row.page_count || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  listAllSections(): SectionItem[] {
    const rows = this.db
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM pages p WHERE p.section_id = s.id AND p.user_id = ? AND p.is_deleted = 0) AS page_count
         FROM sections s
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE s.user_id = ?
         ORDER BY n.sort_order ASC, s.sort_order ASC, s.created_at ASC`,
      )
      .all(this.userId, this.userId, this.userId) as unknown as SectionRow[];

    return rows.map((row) => ({
      id: row.id,
      notebookId: row.notebook_id,
      name: row.name,
      color: row.color,
      sortOrder: row.sort_order,
      pageCount: Number(row.page_count || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getSection(sectionId: string): SectionItem | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*,
                (SELECT COUNT(*) FROM pages p WHERE p.section_id = s.id AND p.user_id = ? AND p.is_deleted = 0) AS page_count
         FROM sections s
         WHERE s.id = ? AND s.user_id = ?`,
      )
      .get(this.userId, sectionId, this.userId) as unknown as SectionRow | undefined;
    if (!row) return undefined;

    return {
      id: row.id,
      notebookId: row.notebook_id,
      name: row.name,
      color: row.color,
      sortOrder: row.sort_order,
      pageCount: Number(row.page_count || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createSection(
    notebookId: string,
    input: { name: string; color?: string },
  ): SectionItem | undefined {
    const nb = this.db
      .prepare('SELECT id FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId);
    if (!nb) return undefined;

    const countRow = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), -1) AS max_order FROM sections WHERE notebook_id = ? AND user_id = ?',
      )
      .get(notebookId, this.userId) as unknown as { cnt: number; max_order: number };

    const id = generateId();
    const now = Date.now();
    const color = input.color ?? GEM_COLORS[countRow.cnt % GEM_COLORS.length];
    const sortOrder = countRow.max_order + 1;

    this.db
      .prepare(
        `INSERT INTO sections (id, user_id, notebook_id, name, color, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, this.userId, notebookId, input.name, color, sortOrder, now, now);

    return this.getSection(id);
  }

  updateSection(
    sectionId: string,
    patch: { name?: string; color?: string; sortOrder?: number; notebookId?: string },
  ): SectionItem | undefined {
    const existing = this.db
      .prepare('SELECT * FROM sections WHERE id = ? AND user_id = ?')
      .get(sectionId, this.userId) as unknown as SectionRow | undefined;
    if (!existing) return undefined;

    let targetNotebookId = existing.notebook_id;
    if (patch.notebookId && patch.notebookId !== existing.notebook_id) {
      const targetNb = this.db
        .prepare('SELECT id FROM notebooks WHERE id = ? AND user_id = ?')
        .get(patch.notebookId, this.userId);
      if (!targetNb) return undefined;
      targetNotebookId = patch.notebookId;
    }

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE sections
         SET name = ?, color = ?, sort_order = ?, notebook_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.color ?? existing.color,
        patch.sortOrder ?? existing.sort_order,
        targetNotebookId,
        now,
        sectionId,
        this.userId,
      );

    return this.getSection(sectionId);
  }

  reorderSections(notebookId: string, orderedIds: string[]): boolean {
    const nb = this.db
      .prepare('SELECT id FROM notebooks WHERE id = ? AND user_id = ?')
      .get(notebookId, this.userId);
    if (!nb) return false;

    const stmt = this.db.prepare(
      'UPDATE sections SET sort_order = ?, updated_at = ? WHERE id = ? AND notebook_id = ? AND user_id = ?',
    );
    const now = Date.now();
    this.db.transaction(() => {
      orderedIds.forEach((id, idx) => {
        stmt.run(idx, now, id, notebookId, this.userId);
      });
    });
    return true;
  }

  deleteSection(sectionId: string): boolean {
    const existing = this.db
      .prepare('SELECT id FROM sections WHERE id = ? AND user_id = ?')
      .get(sectionId, this.userId);
    if (!existing) return false;

    const pageRows = this.db
      .prepare('SELECT id FROM pages WHERE section_id = ? AND user_id = ?')
      .all(sectionId, this.userId) as unknown as Array<{ id: string }>;

    this.db.transaction(() => {
      for (const p of pageRows) {
        this.removePageFts(p.id);
        this.removePageShare(p.id);
      }
      this.db
        .prepare('DELETE FROM sections WHERE id = ? AND user_id = ?')
        .run(sectionId, this.userId);
    });
    return true;
  }

  // ==================== 页面与子页面 ====================

  listPages(sectionId: string): PageSummary[] | undefined {
    const sec = this.db
      .prepare('SELECT id FROM sections WHERE id = ? AND user_id = ?')
      .get(sectionId, this.userId);
    if (!sec) return undefined;

    const rows = this.db
      .prepare(
        `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                n.name AS notebook_name, n.icon AS notebook_icon
         FROM pages p
         JOIN sections s ON s.id = p.section_id AND s.user_id = ?
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE p.section_id = ? AND p.user_id = ? AND p.is_deleted = 0
         ORDER BY p.sort_order ASC, p.created_at DESC`,
      )
      .all(this.userId, this.userId, sectionId, this.userId) as unknown as PageRow[];

    return rows.map(mapPageSummary);
  }

  listPinnedPages(): PageSummary[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                n.name AS notebook_name, n.icon AS notebook_icon
         FROM pages p
         JOIN sections s ON s.id = p.section_id AND s.user_id = ?
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE p.user_id = ? AND p.is_pinned = 1 AND p.is_deleted = 0
         ORDER BY p.updated_at DESC`,
      )
      .all(this.userId, this.userId, this.userId) as unknown as PageRow[];

    return rows.map(mapPageSummary);
  }

  listTrashPages(): PageSummary[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                n.name AS notebook_name, n.icon AS notebook_icon
         FROM pages p
         JOIN sections s ON s.id = p.section_id AND s.user_id = ?
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE p.user_id = ? AND p.is_deleted = 1
         ORDER BY p.updated_at DESC`,
      )
      .all(this.userId, this.userId, this.userId) as unknown as PageRow[];

    return rows.map(mapPageSummary);
  }

  getPage(pageId: string): PageDetail | undefined {
    const row = this.db
      .prepare(
        `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                n.name AS notebook_name, n.icon AS notebook_icon
         FROM pages p
         JOIN sections s ON s.id = p.section_id AND s.user_id = ?
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE p.id = ? AND p.user_id = ?`,
      )
      .get(this.userId, this.userId, pageId, this.userId) as unknown as PageRow | undefined;
    if (!row) return undefined;
    return mapPageDetail(row);
  }

  createPage(
    sectionId: string,
    input: {
      title?: string;
      parentPageId?: string | null;
      contentJson?: string;
      contentText?: string;
    },
  ): PageDetail | undefined {
    const sec = this.db
      .prepare('SELECT id FROM sections WHERE id = ? AND user_id = ?')
      .get(sectionId, this.userId);
    if (!sec) return undefined;

    let resolvedParentId: string | null = null;
    if (input.parentPageId) {
      const parent = this.db
        .prepare(
          'SELECT id, parent_page_id FROM pages WHERE id = ? AND section_id = ? AND user_id = ? AND is_deleted = 0',
        )
        .get(input.parentPageId, sectionId, this.userId) as unknown as
        | { id: string; parent_page_id: string | null }
        | undefined;
      if (!parent) return undefined;
      // Keep clean sub-page nesting anchored to top-level parent if invoked from a child page
      resolvedParentId = parent.id;
      if (parent.parent_page_id !== null && parent.parent_page_id !== parent.id) {
        const grandparent = this.db
          .prepare(
            'SELECT id FROM pages WHERE id = ? AND section_id = ? AND user_id = ? AND is_deleted = 0',
          )
          .get(parent.parent_page_id, sectionId, this.userId);
        if (grandparent) resolvedParentId = parent.parent_page_id;
        // Otherwise the parent's own parent is trashed or gone and it shows as top level:
        // nest under it, detached below so a later restore cannot make a third level
      }
    }

    const encoded = defaultContentCodec.encode(
      input.contentJson ?? EMPTY_DOC_JSON,
      input.contentText ?? '',
    );

    const id = generateId();
    const now = Date.now();
    const title = input.title ?? '';

    this.db.transaction(() => {
      let sortOrder = 0;
      if (resolvedParentId) {
        this.detachStaleParent(resolvedParentId);
        const parentRow = this.db
          .prepare('SELECT sort_order FROM pages WHERE id = ? AND user_id = ?')
          .get(resolvedParentId, this.userId) as unknown as { sort_order: number };
        const maxChildRow = this.db
          .prepare(
            'SELECT COALESCE(MAX(sort_order), ?) AS max_order FROM pages WHERE parent_page_id = ? AND section_id = ? AND user_id = ? AND is_deleted = 0',
          )
          .get(parentRow.sort_order, resolvedParentId, sectionId, this.userId) as unknown as {
          max_order: number;
        };
        sortOrder = maxChildRow.max_order + 1;
        this.db
          .prepare(
            'UPDATE pages SET sort_order = sort_order + 1 WHERE section_id = ? AND user_id = ? AND sort_order >= ?',
          )
          .run(sectionId, this.userId, sortOrder);
      } else {
        // Place newly created top-level page at the top of the section
        this.db
          .prepare(
            'UPDATE pages SET sort_order = sort_order + 1 WHERE section_id = ? AND user_id = ?',
          )
          .run(sectionId, this.userId);
        sortOrder = 0;
      }

      this.db
        .prepare(
          `INSERT INTO pages (
             id, user_id, section_id, parent_page_id, title,
             content_json, content_text, encryption_ver,
             is_pinned, is_deleted, sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
        )
        .run(
          id,
          this.userId,
          sectionId,
          resolvedParentId,
          title,
          encoded.contentJson,
          encoded.contentText,
          encoded.encryptionVer,
          sortOrder,
          now,
          now,
        );

      this.upsertPageFts(id, title, input.contentText ?? '');
    });

    return this.getPage(id);
  }

  updatePageWithCheck(
    pageId: string,
    patch: {
      title?: string;
      contentJson?: string;
      contentText?: string;
      isPinned?: boolean;
      isDeleted?: boolean;
      sectionId?: string;
      parentPageId?: string | null;
      sortOrder?: number;
      expectedUpdatedAt?: number;
    },
  ):
    | {
        status: 'ok';
        page: PageDetail;
        previousSectionId: string;
        /** Parent or section changed */
        moved: boolean;
        /** Anything besides the tree position was written (updated_at advanced) */
        contentUpdated: boolean;
      }
    | { status: 'conflict'; serverPage: PageDetail }
    | { status: 'not_found' }
    | { status: 'invalid'; reason: PageMoveInvalidReason } {
    const existing = this.db
      .prepare('SELECT * FROM pages WHERE id = ? AND user_id = ?')
      .get(pageId, this.userId) as unknown as PageRow | undefined;
    if (!existing) return { status: 'not_found' };

    if (
      patch.expectedUpdatedAt !== undefined &&
      existing.updated_at !== patch.expectedUpdatedAt
    ) {
      const serverPage = this.getPage(pageId);
      if (!serverPage) return { status: 'not_found' };
      return { status: 'conflict', serverPage };
    }

    const changesSection = patch.sectionId !== undefined && patch.sectionId !== existing.section_id;
    const changesParent =
      patch.parentPageId !== undefined && patch.parentPageId !== existing.parent_page_id;
    let movePlan: PageMovePlan | null = null;
    if (changesSection || changesParent) {
      const planned = this.planPageMove(pageId, {
        sectionId: patch.sectionId,
        // Moving to another section without naming a parent detaches the page to top level
        parentPageId:
          patch.parentPageId !== undefined
            ? patch.parentPageId
            : changesSection
              ? null
              : existing.parent_page_id,
      });
      if (planned.status !== 'ok') return planned;
      movePlan = planned.plan;
    }

    // A PATCH that names a tree position places the page by the move rules; a raw sortOrder
    // sent with it is ignored, so a first attempt and a retry end in the same order
    const namesPosition = patch.sectionId !== undefined || patch.parentPageId !== undefined;
    const sortOrderPatch = namesPosition ? undefined : patch.sortOrder;
    // A PATCH that only names a tree position behaves like POST /move: updated_at stays,
    // so editors open on this page keep a valid optimistic-concurrency baseline
    const positionOnly =
      namesPosition &&
      patch.title === undefined &&
      patch.contentJson === undefined &&
      patch.contentText === undefined &&
      patch.isPinned === undefined &&
      patch.isDeleted === undefined &&
      sortOrderPatch === undefined;
    if (positionOnly && !movePlan) {
      // Already there (e.g. a retried request): nothing to write
      const current = this.getPage(pageId);
      if (!current) return { status: 'not_found' };
      return {
        status: 'ok',
        page: current,
        previousSectionId: existing.section_id,
        moved: false,
        contentUpdated: false,
      };
    }
    if (movePlan && positionOnly) {
      const plan = movePlan;
      this.db.transaction(() => this.applyPageMove(plan));
      const moved = this.getPage(pageId);
      if (!moved) return { status: 'not_found' };
      return {
        status: 'ok',
        page: moved,
        previousSectionId: existing.section_id,
        moved: true,
        contentUpdated: false,
      };
    }

    const decodedExisting = defaultContentCodec.decode({
      contentJson: existing.content_json,
      contentText: existing.content_text,
      encryptionVer: existing.encryption_ver,
    });

    const nextTitle = patch.title ?? existing.title;
    const nextContentJson = patch.contentJson ?? decodedExisting.contentJson;
    const nextContentText = patch.contentText ?? decodedExisting.contentText;
    const encoded = defaultContentCodec.encode(nextContentJson, nextContentText);

    const nextPinned =
      patch.isPinned !== undefined ? (patch.isPinned ? 1 : 0) : existing.is_pinned;
    const nextDeleted =
      patch.isDeleted !== undefined ? (patch.isDeleted ? 1 : 0) : existing.is_deleted;
    const nextSortOrder = sortOrderPatch ?? existing.sort_order;
    // Guarantee strictly monotonic updated_at so optimistic concurrency detects sub-ms writes
    const now = Math.max(Date.now(), existing.updated_at + 1);

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE pages
           SET title = ?,
               content_json = ?, content_text = ?, encryption_ver = ?,
               is_pinned = ?, is_deleted = ?, sort_order = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .run(
          nextTitle,
          encoded.contentJson,
          encoded.contentText,
          encoded.encryptionVer,
          nextPinned,
          nextDeleted,
          nextSortOrder,
          now,
          pageId,
          this.userId,
        );

      if (movePlan) this.applyPageMove(movePlan);

      // A restored page keeps the sort_order it had when trashed, which may no longer sit inside
      // its parent's group (the parent may have moved since), and a raw sortOrder can land
      // anywhere: regroup the section. A move already wrote a grouped order.
      if (
        (existing.is_deleted === 1 && nextDeleted === 0) ||
        sortOrderPatch !== undefined
      ) {
        const sectionId = movePlan?.toSectionId ?? existing.section_id;
        this.writeSectionPageOrder(groupPageOrder(this.listLivePageNodes(sectionId)));
      }

      if (nextDeleted === 1) {
        this.removePageFts(pageId);
        this.removePageShare(pageId);
      } else {
        this.upsertPageFts(pageId, nextTitle, nextContentText);
      }
    });

    const updated = this.getPage(pageId);
    if (!updated) return { status: 'not_found' };
    return {
      status: 'ok',
      page: updated,
      previousSectionId: existing.section_id,
      moved: movePlan !== null,
      contentUpdated: true,
    };
  }

  updatePage(
    pageId: string,
    patch: {
      title?: string;
      contentJson?: string;
      contentText?: string;
      isPinned?: boolean;
      isDeleted?: boolean;
      sectionId?: string;
      parentPageId?: string | null;
      sortOrder?: number;
    },
  ): PageDetail | undefined {
    const result = this.updatePageWithCheck(pageId, patch);
    return result.status === 'ok' ? result.page : undefined;
  }

  reorderPages(sectionId: string, orderedIds: string[]): boolean {
    const sec = this.db
      .prepare('SELECT id FROM sections WHERE id = ? AND user_id = ?')
      .get(sectionId, this.userId);
    if (!sec) return false;

    const rows = this.listLivePageNodes(sectionId);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const requested: PageOrderNode[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const node = byId.get(id);
      if (!node || seen.has(id)) continue;
      seen.add(id);
      requested.push(node);
    }
    const rest = rows.filter((r) => !seen.has(r.id));
    // Subpages always follow their parent, whatever order the client sent
    const order = groupPageOrder([...requested, ...rest]);
    this.db.transaction(() => this.writeSectionPageOrder(order));
    return true;
  }

  /**
   * Moves a page to a new parent (or to top level), optionally to another section,
   * keeping the two-level page tree intact: a page that becomes a subpage brings its own
   * subpages along as siblings under the new parent. Does not touch updated_at, so an
   * open editor's optimistic-concurrency baseline stays valid.
   */
  movePage(
    pageId: string,
    target: PageMoveTarget,
  ):
    | {
        status: 'ok';
        page: PageDetail;
        pages: PageSummary[];
        previousSectionId: string;
        movedPageIds: string[];
      }
    | { status: 'not_found' }
    | { status: 'invalid'; reason: PageMoveInvalidReason } {
    const planned = this.planPageMove(pageId, target);
    if (planned.status !== 'ok') return planned;
    const { plan } = planned;
    this.db.transaction(() => this.applyPageMove(plan));
    const page = this.getPage(pageId);
    const pages = this.listPages(plan.toSectionId);
    if (!page || !pages) return { status: 'not_found' };
    return {
      status: 'ok',
      page,
      pages,
      previousSectionId: plan.fromSectionId,
      movedPageIds: plan.movedPageIds,
    };
  }

  private listLivePageNodes(sectionId: string): PageOrderNode[] {
    const rows = this.db
      .prepare(
        `SELECT id, parent_page_id FROM pages
         WHERE section_id = ? AND user_id = ? AND is_deleted = 0
         ORDER BY sort_order ASC, created_at DESC`,
      )
      .all(sectionId, this.userId) as unknown as Array<{ id: string; parent_page_id: string | null }>;
    return rows.map((r) => ({ id: r.id, parentPageId: r.parent_page_id }));
  }

  private writeSectionPageOrder(orderedIds: readonly string[]): void {
    const stmt = this.db.prepare('UPDATE pages SET sort_order = ? WHERE id = ? AND user_id = ?');
    orderedIds.forEach((id, idx) => {
      stmt.run(idx, id, this.userId);
    });
  }

  private planPageMove(
    pageId: string,
    target: PageMoveTarget,
  ):
    | { status: 'ok'; plan: PageMovePlan }
    | { status: 'not_found' }
    | { status: 'invalid'; reason: PageMoveInvalidReason } {
    const page = this.db
      .prepare(
        'SELECT id, section_id, parent_page_id FROM pages WHERE id = ? AND user_id = ? AND is_deleted = 0',
      )
      .get(pageId, this.userId) as unknown as
      | { id: string; section_id: string; parent_page_id: string | null }
      | undefined;
    if (!page) return { status: 'not_found' };

    const fromSectionId = page.section_id;
    const toSectionId = target.sectionId ?? fromSectionId;
    const crossSection = toSectionId !== fromSectionId;
    if (crossSection) {
      const sec = this.db
        .prepare('SELECT id FROM sections WHERE id = ? AND user_id = ?')
        .get(toSectionId, this.userId);
      if (!sec) return { status: 'not_found' };
    }
    if (target.beforeId && target.afterId) return { status: 'invalid', reason: 'invalid_anchor' };

    const sourceNodes = this.listLivePageNodes(fromSectionId);
    const sourceIds = new Set(sourceNodes.map((n) => n.id));
    // Every live descendant moves along, found the same way applyPageMove writes them (through
    // trashed pages too). Only data from older versions goes deeper than one level; those pages
    // are flattened to subpages like the direct ones. Kept in their current list order.
    const sourceIndex = new Map(sourceNodes.map((n, i) => [n.id, i]));
    const rank = (id: string) => sourceIndex.get(id) ?? Number.MAX_SAFE_INTEGER;
    const childIds = this.listDescendantIds(pageId, { liveOnly: true }).sort(
      (a, b) => rank(a) - rank(b),
    );
    const movingIds = [pageId, ...childIds];
    const moving = new Set(movingIds);

    const targetNodes = crossSection ? this.listLivePageNodes(toSectionId) : sourceNodes;
    const remaining = targetNodes.filter((n) => !moving.has(n.id));
    const remainingById = new Map(remaining.map((n) => [n.id, n]));
    const isTopLevel = (n: PageOrderNode) =>
      n.parentPageId === null || n.parentPageId === n.id || !remainingById.has(n.parentPageId);

    const parentId = target.parentPageId;
    if (parentId !== null) {
      // A page cannot go under itself or under one of its own subpages
      if (moving.has(parentId)) return { status: 'invalid', reason: 'invalid_parent' };
      // Nor under a deeper descendant, which only data from older versions can have
      const parentOf = new Map(
        [...sourceNodes, ...targetNodes].map((n) => [n.id, n.parentPageId] as const),
      );
      const seen = new Set<string>();
      for (let id: string | null | undefined = parentId; id && !seen.has(id); id = parentOf.get(id)) {
        if (id === pageId) return { status: 'invalid', reason: 'invalid_parent' };
        seen.add(id);
      }
      const parentNode = remainingById.get(parentId);
      if (!parentNode) return { status: 'not_found' };
      // Only two levels: the new parent must itself be a top-level page
      if (!isTopLevel(parentNode)) return { status: 'invalid', reason: 'invalid_parent' };
    }

    const anchorId = target.beforeId ?? target.afterId;
    const anchor = anchorId ? remainingById.get(anchorId) : undefined;
    if (anchorId && !anchor) {
      // Unknown to this user (missing or another account's page): 404, like every other lookup
      const known = this.db
        .prepare('SELECT id FROM pages WHERE id = ? AND user_id = ?')
        .get(anchorId, this.userId);
      return known ? { status: 'invalid', reason: 'invalid_anchor' } : { status: 'not_found' };
    }

    const order = groupPageOrder(remaining);
    const indexOf = (id: string) => order.indexOf(id);
    // Index just past a top-level page and all of its subpages
    const groupEnd = (topId: string) => {
      let end = indexOf(topId) + 1;
      while (end < order.length && remainingById.get(order[end])?.parentPageId === topId) end += 1;
      return end;
    };

    let insertAt: number;
    if (parentId !== null) {
      if (anchor) {
        if (target.afterId === parentId) {
          insertAt = indexOf(parentId) + 1;
        } else if (anchor.parentPageId !== parentId || anchor.id === parentId) {
          return { status: 'invalid', reason: 'invalid_anchor' };
        } else {
          insertAt = target.beforeId ? indexOf(anchor.id) : indexOf(anchor.id) + 1;
        }
      } else {
        insertAt = groupEnd(parentId);
      }
    } else if (anchor) {
      if (!isTopLevel(anchor)) return { status: 'invalid', reason: 'invalid_anchor' };
      insertAt = target.beforeId ? indexOf(anchor.id) : groupEnd(anchor.id);
    } else if (crossSection) {
      insertAt = 0;
    } else if (
      page.parent_page_id !== null &&
      page.parent_page_id !== pageId &&
      sourceIds.has(page.parent_page_id)
    ) {
      // Promoted subpage lands right after its former parent's group
      insertAt = groupEnd(page.parent_page_id);
    } else {
      // Already top-level in this section: keep its place
      const full = groupPageOrder(sourceNodes);
      insertAt = full.slice(0, full.indexOf(pageId)).filter((id) => !moving.has(id)).length;
    }

    order.splice(insertAt, 0, ...movingIds);
    const parentById = new Map(remaining.map((n) => [n.id, n.parentPageId]));
    parentById.set(pageId, parentId);
    for (const id of childIds) parentById.set(id, parentId ?? pageId);
    const finalOrder = groupPageOrder(
      order.map((id) => ({ id, parentPageId: parentById.get(id) ?? null })),
    );

    return {
      status: 'ok',
      plan: {
        pageId,
        fromSectionId,
        toSectionId,
        parentPageId: parentId,
        order: finalOrder,
        movedPageIds: movingIds,
      },
    };
  }

  /**
   * A page shows as top level when its parent is trashed or gone. Before it takes subpages,
   * drop that stale link, or restoring the old parent would put the tree three levels deep.
   */
  private detachStaleParent(parentId: string): void {
    this.db
      .prepare(
        `UPDATE pages SET parent_page_id = NULL
         WHERE id = ? AND user_id = ? AND parent_page_id IS NOT NULL
           AND (parent_page_id = id OR NOT EXISTS (
             SELECT 1 FROM pages p
             WHERE p.id = pages.parent_page_id AND p.user_id = pages.user_id
               AND p.section_id = pages.section_id AND p.is_deleted = 0
           ))`,
      )
      .run(parentId, this.userId);
  }

  /** All pages below this one at any depth (through trashed pages too), never the page itself */
  private listDescendantIds(pageId: string, options: { liveOnly: boolean }): string[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE descendants(id) AS (
           SELECT id FROM pages WHERE parent_page_id = ? AND user_id = ?
           UNION
           SELECT p.id FROM pages p JOIN descendants d ON p.parent_page_id = d.id
           WHERE p.user_id = ?
         )
         SELECT p.id FROM pages p JOIN descendants d ON p.id = d.id
         WHERE p.user_id = ? AND p.id != ?${options.liveOnly ? ' AND p.is_deleted = 0' : ''}`,
      )
      .all(pageId, this.userId, this.userId, this.userId, pageId) as unknown as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  private applyPageMove(plan: PageMovePlan): void {
    if (plan.parentPageId !== null) this.detachStaleParent(plan.parentPageId);
    this.db
      .prepare('UPDATE pages SET section_id = ?, parent_page_id = ? WHERE id = ? AND user_id = ?')
      .run(plan.toSectionId, plan.parentPageId, plan.pageId, this.userId);
    // All descendants (trashed ones included, so a later restore stays consistent) follow the
    // page: under a new parent they become its siblings, otherwise its subpages. Deeper levels,
    // which only older versions could store, are flattened the same way.
    const descendantIds = this.listDescendantIds(plan.pageId, { liveOnly: false });
    const stmt = this.db.prepare(
      'UPDATE pages SET section_id = ?, parent_page_id = ? WHERE id = ? AND user_id = ?',
    );
    for (const id of descendantIds) {
      stmt.run(plan.toSectionId, plan.parentPageId ?? plan.pageId, id, this.userId);
    }
    this.writeSectionPageOrder(plan.order);
  }

  deletePage(pageId: string, permanent = false): boolean {
    const existing = this.db
      .prepare('SELECT id FROM pages WHERE id = ? AND user_id = ?')
      .get(pageId, this.userId);
    if (!existing) return false;

    this.db.transaction(() => {
      this.removePageFts(pageId);
      this.removePageShare(pageId);
      if (permanent) {
        this.db
          .prepare('DELETE FROM pages WHERE id = ? AND user_id = ?')
          .run(pageId, this.userId);
      } else {
        this.db
          .prepare(
            'UPDATE pages SET is_deleted = 1, is_pinned = 0, updated_at = ? WHERE id = ? AND user_id = ?',
          )
          .run(Date.now(), pageId, this.userId);
      }
    });
    return true;
  }

  emptyTrash(): number {
    const trashRows = this.db
      .prepare('SELECT id FROM pages WHERE user_id = ? AND is_deleted = 1')
      .all(this.userId) as unknown as Array<{ id: string }>;

    this.db.transaction(() => {
      for (const row of trashRows) {
        this.removePageFts(row.id);
        this.removePageShare(row.id);
      }
      this.db
        .prepare('DELETE FROM pages WHERE user_id = ? AND is_deleted = 1')
        .run(this.userId);
    });
    return trashRows.length;
  }

  private removePageShare(pageId: string): void {
    this.db
      .prepare('DELETE FROM page_shares WHERE page_id = ? AND user_id = ?')
      .run(pageId, this.userId);
  }

  // ==================== 页面分享（user_id 隔离） ====================

  getActivePageForShare(pageId: string): { id: string } | undefined {
    return this.db
      .prepare('SELECT id FROM pages WHERE id = ? AND user_id = ? AND is_deleted = 0')
      .get(pageId, this.userId) as unknown as { id: string } | undefined;
  }

  getPageShareRow(pageId: string): PageShareRow | undefined {
    return this.db
      .prepare(
        `SELECT ps.*
         FROM page_shares ps
         JOIN pages p ON p.id = ps.page_id AND p.user_id = ps.user_id
         WHERE ps.page_id = ? AND ps.user_id = ? AND p.is_deleted = 0`,
      )
      .get(pageId, this.userId) as unknown as PageShareRow | undefined;
  }

  upsertPageShareRow(input: {
    pageId: string;
    tokenHash: string;
    tokenEnc: string;
    passwordHash: string | null;
    allowAttachments: boolean;
    expiresAt: number | null;
    expectedShareId: string | null;
    expectedUpdatedAt: number | null;
  }):
    | { status: 'ok'; row: PageShareRow }
    | { status: 'conflict' }
    | { status: 'not_found' } {
    return this.db.transaction(() => {
      const page = this.getActivePageForShare(input.pageId);
      if (!page) return { status: 'not_found' };

      const existing = this.getPageShareRow(input.pageId);
      if (
        (existing?.id ?? null) !== input.expectedShareId ||
        (existing?.updated_at ?? null) !== input.expectedUpdatedAt
      ) {
        return { status: 'conflict' };
      }

      const now = Date.now();
      if (!existing) {
        const id = generateId();
        this.db
          .prepare(
            `INSERT INTO page_shares (
               id, user_id, page_id, token_hash, token_enc, password_hash,
               allow_attachments, expires_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            this.userId,
            input.pageId,
            input.tokenHash,
            input.tokenEnc,
            input.passwordHash,
            input.allowAttachments ? 1 : 0,
            input.expiresAt,
            now,
            now,
          );
      } else {
        const nextUpdatedAt = Math.max(now, existing.updated_at + 1);
        this.db
          .prepare(
            `UPDATE page_shares
             SET password_hash = ?, allow_attachments = ?, expires_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .run(
            input.passwordHash,
            input.allowAttachments ? 1 : 0,
            input.expiresAt,
            nextUpdatedAt,
            existing.id,
            this.userId,
          );
      }

      const saved = this.getPageShareRow(input.pageId);
      return saved ? { status: 'ok', row: saved } : { status: 'not_found' };
    });
  }

  regeneratePageShareToken(input: {
    pageId: string;
    tokenHash: string;
    tokenEnc: string;
    passwordHash?: string | null;
    allowAttachments?: boolean;
    expiresAt?: number | null;
    expectedShareId?: string | null;
    expectedUpdatedAt?: number | null;
  }):
    | { status: 'ok'; row: PageShareRow }
    | { status: 'conflict' }
    | { status: 'not_found' } {
    return this.db.transaction(() => {
      const existing = this.getPageShareRow(input.pageId);
      if (!existing) {
        return input.expectedShareId ? { status: 'conflict' } : { status: 'not_found' };
      }

      if (
        (input.expectedShareId !== undefined && existing.id !== input.expectedShareId) ||
        (input.expectedUpdatedAt !== undefined && existing.updated_at !== input.expectedUpdatedAt)
      ) {
        return { status: 'conflict' };
      }

      const nextUpdatedAt = Math.max(Date.now(), existing.updated_at + 1);
      const nextPasswordHash =
        input.passwordHash !== undefined ? input.passwordHash : existing.password_hash;
      const nextAllowAttachments =
        input.allowAttachments !== undefined
          ? input.allowAttachments
            ? 1
            : 0
          : existing.allow_attachments;
      const nextExpiresAt =
        input.expiresAt !== undefined ? input.expiresAt : existing.expires_at;

      this.db
        .prepare(
          `UPDATE page_shares
           SET token_hash = ?, token_enc = ?, password_hash = ?,
               allow_attachments = ?, expires_at = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        )
        .run(
          input.tokenHash,
          input.tokenEnc,
          nextPasswordHash,
          nextAllowAttachments,
          nextExpiresAt,
          nextUpdatedAt,
          existing.id,
          this.userId,
        );

      const updated = this.getPageShareRow(input.pageId);
      return updated ? { status: 'ok', row: updated } : { status: 'not_found' };
    });
  }

  revokePageShare(
    pageId: string,
    expected?: { expectedShareId?: string | null; expectedUpdatedAt?: number | null },
  ): 'ok' | 'conflict' | 'not_found' {
    return this.db.transaction(() => {
      const existing = this.getPageShareRow(pageId);
      if (!existing) {
        return expected?.expectedShareId ? 'conflict' : 'not_found';
      }
      if (
        (expected?.expectedShareId !== undefined && existing.id !== expected.expectedShareId) ||
        (expected?.expectedUpdatedAt !== undefined && existing.updated_at !== expected.expectedUpdatedAt)
      ) {
        return 'conflict';
      }
      const result = this.db
        .prepare('DELETE FROM page_shares WHERE id = ? AND page_id = ? AND user_id = ?')
        .run(existing.id, pageId, this.userId);
      return result.changes > 0 ? 'ok' : 'not_found';
    });
  }

  // ==================== 附件与检索（阶段三扩展） ====================

  getAttachment(attachmentId: string) {
    return this.db
      .prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?')
      .get(attachmentId, this.userId);
  }

  searchPagesQuick(rawQuery: string, limit = 30): PageSummary[] {
    const q = rawQuery.trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
    if (!q) {
      const rows = this.db
        .prepare(
          `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                  n.name AS notebook_name, n.icon AS notebook_icon
           FROM pages p
           JOIN sections s ON s.id = p.section_id AND s.user_id = ?
           JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
           WHERE p.user_id = ? AND p.is_deleted = 0
           ORDER BY p.updated_at DESC
           LIMIT ?`,
        )
        .all(this.userId, this.userId, this.userId, limit) as unknown as PageRow[];
      return rows.map(mapPageSummary);
    }

    const rows = this.db
      .prepare(
        `SELECT p.*, s.notebook_id, s.name AS section_name, s.color AS section_color,
                n.name AS notebook_name, n.icon AS notebook_icon
         FROM pages p
         JOIN sections s ON s.id = p.section_id AND s.user_id = ?
         JOIN notebooks n ON n.id = s.notebook_id AND n.user_id = ?
         WHERE p.user_id = ? AND p.is_deleted = 0
           AND (instr(lower(p.title), lower(?)) > 0 OR instr(lower(p.content_text), lower(?)) > 0 OR instr(lower(s.name), lower(?)) > 0)
         ORDER BY p.updated_at DESC
         LIMIT ?`,
      )
      .all(
        this.userId,
        this.userId,
        this.userId,
        q,
        q,
        q,
        limit,
      ) as unknown as PageRow[];

    return rows.map(mapPageSummary);
  }
}

export function createScopedDb(db: SqlDb, userId: string): ScopedDatabase {
  return new ScopedDatabase(db, userId);
}

