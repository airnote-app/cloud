import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil } from 'lucide-react';
import {
  GEM_COLORS,
  type AuthUser,
  type NotebookItem,
  type PageSummary,
  type SectionItem,
} from '@shared/types';
import { notesApi } from '@client/api/client';
import { BrandLogo } from '@client/components/BrandLogo';
import { NoteEditor } from '@client/components/editor/NoteEditor';
import {
  MovePageModal,
  NotebookDialog,
  SectionDialog,
} from '@client/components/modals/NoteModals';
import { SharePageModal } from '@client/components/modals/SharePageModal';
import { NotificationBell } from '@client/components/notifications/NotificationBell';
import { formatRelativeTime } from '@client/i18n/format';
import { getActiveNotificationUserId, pushAppNotification } from '@client/stores/notifications';
import type { WorkspaceController } from '@client/stores/useWorkspace';
import { burstSparkles, triggerEntranceSheen } from '@client/utils/effects';
import {
  buildPageMarkdownDocument,
  copyTextToClipboard,
  downloadTextFile,
  sanitizeMarkdownFilename,
  tiptapJsonToMarkdown,
} from '@client/utils/markdown';
import {
  buildPageNestingInfo,
  buildPageTreeState,
  isNestedPage,
  loadExpandedParentIds,
  saveExpandedParentIds,
} from '@client/utils/pageTree';

export type MobileScreen = 'notebooks' | 'sections' | 'pages' | 'editor';

interface MobileWorkspaceProps {
  user: AuthUser;
  workspace: WorkspaceController;
  screen: MobileScreen;
  onScreenChange: (screen: MobileScreen) => void;
  softGlow: boolean;
  interactionLocked?: boolean;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  onToast: (message: string) => void;
}

export function MobileWorkspace({
  user,
  workspace,
  screen,
  onScreenChange,
  softGlow,
  interactionLocked = false,
  onOpenSearch,
  onOpenSettings,
  onLogout,
  onToast,
}: MobileWorkspaceProps) {
  const { t } = useTranslation(['workspace', 'common', 'notifications']);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [secFilter, setSecFilter] = useState('');
  const [expandedParentIds, setExpandedParentIds] = useState<Set<string>>(() =>
    loadExpandedParentIds(),
  );
  const [userSheetOpen, setUserSheetOpen] = useState(false);
  const [pinnedSheetOpen, setPinnedSheetOpen] = useState(false);
  const [trashSheetOpen, setTrashSheetOpen] = useState(false);
  const [sectionGridOpen, setSectionGridOpen] = useState(false);
  const [actionPage, setActionPage] = useState<PageSummary | null>(null);
  const [moveDialog, setMoveDialog] = useState<{
    page: PageSummary;
    initialSectionId?: string;
  } | null>(null);
  const [shareDialogState, setShareDialogState] = useState<{
    page: PageSummary;
    draftUnsavedWarning: boolean;
  } | null>(null);

  const [nbDialog, setNbDialog] = useState<{ mode: 'create' | 'edit'; item?: NotebookItem } | null>(
    null,
  );
  const [secDialog, setSecDialog] = useState<{
    mode: 'create' | 'edit';
    item?: SectionItem;
  } | null>(null);

  const [mobileEditing, setMobileEditing] = useState(false);
  const autoEditPageIdRef = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    triggerEntranceSheen(softGlow);
  }, [screen, softGlow]);

  const {
    notebooks,
    allSections,
    sections,
    pages,
    pinnedPages,
    trashPages,
    activeNotebook,
    activeSection,
    activePage,
    activePageShareState,
    commitActivePageShare,
    markActivePageShareUnknown,
    syncStatus,
    remoteRevision,
    attachmentRevision,
    setEditorActive,
  } = workspace;

  const isDisplayedShareMatch = Boolean(activePage && activePageShareState.pageId === activePage.id);
  const activePageShare = isDisplayedShareMatch ? activePageShareState.share : null;
  const activePageShareStatus = isDisplayedShareMatch ? activePageShareState.status : 'loading';
  const isActivePagePubliclyShared = Boolean(
    activePageShare &&
      (activePageShare.expiresAt === null || activePageShare.expiresAt > Date.now()),
  );
  const attachmentLabelMode: 'private' | 'shared' | 'neutral' = isActivePagePubliclyShared
    ? 'shared'
    : activePageShareStatus === 'loaded'
      ? 'private'
      : 'neutral';

  // Report mobile edit mode as an active editing state for conservative remote-update prompts
  useEffect(() => {
    setEditorActive('mobile-edit', screen === 'editor' && mobileEditing);
    return () => setEditorActive('mobile-edit', false);
  }, [screen, mobileEditing, setEditorActive]);

  // If the open page disappears remotely (e.g. deleted on another device), return to pages list
  useEffect(() => {
    if (screen === 'editor' && !activePage) {
      onScreenChange('pages');
    }
  }, [screen, activePage, onScreenChange]);

  // Default to read-only when opening any existing page on mobile; stay in edit mode for newly created pages
  useEffect(() => {
    if (screen !== 'editor') {
      setMobileEditing(false);
      return;
    }
    if (activePage?.id && autoEditPageIdRef.current === activePage.id) {
      autoEditPageIdRef.current = null;
      setMobileEditing(true);
      return;
    }
    setMobileEditing(false);
  }, [activePage?.id, screen]);

  const toggleParentExpanded = useCallback((parentId: string) => {
    setExpandedParentIds((prev) => {
      const next = new Set(prev);
      if (next.has(parentId)) {
        next.delete(parentId);
      } else {
        next.add(parentId);
      }
      saveExpandedParentIds(next);
      return next;
    });
  }, []);

  const ensureParentExpanded = useCallback((parentId: string | null | undefined) => {
    if (!parentId) return;
    setExpandedParentIds((prev) => {
      if (prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.add(parentId);
      saveExpandedParentIds(next);
      return next;
    });
  }, []);

  // Auto-expand parent when navigating to a subpage
  useEffect(() => {
    if (activePage?.parentPageId) {
      ensureParentExpanded(activePage.parentPageId);
    }
  }, [activePage?.id, activePage?.parentPageId, ensureParentExpanded]);

  const { childCountByParent, visiblePages } = useMemo(
    () => buildPageTreeState(pages, expandedParentIds),
    [pages, expandedParentIds],
  );
  const pageNesting = useMemo(() => buildPageNestingInfo(pages), [pages]);

  const loadSectionPages = useCallback(
    async (sectionId: string) => (await notesApi.listPages(sectionId)).pages,
    [],
  );

  const handleMovePage = async (
    pageId: string,
    target: { sectionId?: string; parentPageId: string | null },
  ) => {
    const res = await workspace.movePage(pageId, target);
    if (!res) return;
    if (res.page.parentPageId) ensureParentExpanded(res.page.parentPageId);
    // The open page left the section on screen: go back to the list
    if (screen === 'editor' && res.previousSectionId !== res.page.sectionId) {
      onScreenChange('pages');
    }
  };

  const filteredSections = secFilter.trim()
    ? sections.filter((s) => s.name.toLowerCase().includes(secFilter.trim().toLowerCase()))
    : sections;

  const openNotebook = async (nbId: string) => {
    setSecFilter('');
    await workspace.selectNotebook(nbId);
    onScreenChange('sections');
  };

  const openSection = async (secId: string) => {
    await workspace.loadSectionPages(secId);
    onScreenChange('pages');
  };

  const openEditorForPage = async (pageId: string) => {
    setMobileEditing(false);
    await workspace.loadPageDetail(pageId);
    onScreenChange('editor');
  };

  const handleMobileCreatePage = async (e: MouseEvent) => {
    if (!activeSection) return;
    burstSparkles(e, softGlow);
    const created = await workspace.createPage(activeSection.id, null);
    if (created) {
      autoEditPageIdRef.current = created.id;
      setMobileEditing(true);
      onScreenChange('editor');
      window.setTimeout(() => titleInputRef.current?.focus(), 80);
    }
  };

  const handleMobileAddSubpage = async (e: MouseEvent, target: PageSummary) => {
    burstSparkles(e, softGlow);
    const created = await workspace.createPage(target.sectionId, target.id);
    if (created) {
      ensureParentExpanded(created.parentPageId ?? target.id);
      autoEditPageIdRef.current = created.id;
      setMobileEditing(true);
      onScreenChange('editor');
      window.setTimeout(() => titleInputRef.current?.focus(), 80);
    }
  };

  const handleMobileCopyContent = async (target: PageSummary, e: MouseEvent) => {
    try {
      let detail = activePage && activePage.id === target.id ? activePage : null;
      if (!detail) {
        const res = await notesApi.getPage(target.id);
        detail = res.page;
      }
      const md = tiptapJsonToMarkdown(detail.contentJson, detail.contentText);
      const textToCopy = md || detail.contentText || '';
      if (!textToCopy.trim()) {
        onToast(t('workspace:toast.pageEmpty'));
        return;
      }
      const ok = await copyTextToClipboard(textToCopy);
      if (ok) {
        burstSparkles(e, softGlow);
        onToast(t('workspace:toast.copiedEditorContent'));
      } else {
        onToast(t('workspace:toast.copyPermissionError'));
      }
    } catch {
      onToast(t('workspace:toast.copyFailed'));
    }
  };

  const handleMobileExportMarkdown = async (target: PageSummary, e: MouseEvent) => {
    const expectedUserId = user.id;
    try {
      let detail = activePage && activePage.id === target.id ? activePage : null;
      if (!detail) {
        const res = await notesApi.getPage(target.id);
        detail = res.page;
      }
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) {
        return;
      }
      const untitled = t('workspace:page.untitled');
      const mdDoc = buildPageMarkdownDocument(detail, untitled);
      const filename = sanitizeMarkdownFilename(detail.title, untitled);
      downloadTextFile(filename, mdDoc);
      burstSparkles(e, softGlow);
      onToast(t('workspace:toast.markdownExported', { filename }));
      pushAppNotification({
        title: t('notifications:items.markdownExportedTitle'),
        titleKey: 'notifications:items.markdownExportedTitle',
        body: filename,
        category: 'backup',
        severity: 'success',
        persist: false,
        expectedUserId,
      });
    } catch {
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) {
        return;
      }
      onToast(t('workspace:toast.markdownExportFailed'));
      pushAppNotification({
        title: t('notifications:items.markdownExportFailedTitle'),
        titleKey: 'notifications:items.markdownExportFailedTitle',
        body: t('notifications:items.markdownExportFailedBody'),
        bodyKey: 'notifications:items.markdownExportFailedBody',
        category: 'backup',
        severity: 'critical',
        dedupeKey: `backup:md:${target.id}`,
        persist: false,
        expectedUserId,
      });
    }
  };

  const renderTopRightActions = () => (
    <div className="flex items-center gap-2 shrink-0">
      <NotificationBell variant="mobile" />
      <button
        type="button"
        onClick={onOpenSearch}
        aria-label={t('workspace:sidebar.globalSearch')}
        className="w-10 h-10 rounded-2xl flex items-center justify-center cursor-pointer"
        style={{
          background: 'var(--glass-elevated)',
          border: '1px solid var(--rim-outer)',
          color: 'var(--text-secondary)',
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => setUserSheetOpen(true)}
        aria-label={t('workspace:sidebar.accountAria')}
        className="w-10 h-10 rounded-2xl btn-crystal flex items-center justify-center text-xs font-bold cursor-pointer"
      >
        {user.displayName.slice(0, 1)}
      </button>
    </div>
  );

  return (
    <div
      className={`md:hidden relative z-10 flex-1 flex flex-col h-[100dvh] overflow-hidden${interactionLocked ? ' pointer-events-none select-none opacity-85' : ''}`}
      aria-busy={interactionLocked || undefined}
    >
      {/* ==================== L1: 笔记本（纯净书架，不混排分区） ==================== */}
      {screen === 'notebooks' && (
        <div className="relative flex-1 flex flex-col overflow-hidden animate-crystal">
          <header className="px-4 pt-3 pb-3 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <BrandLogo size="sm" />
              <span className="text-lg font-extrabold tracking-tight">AirNote</span>
            </div>
            {renderTopRightActions()}
          </header>

          <div className="flex-1 overflow-y-auto px-4 pb-28 space-y-4">
            {/* ★ 星标置顶直达卡 */}
            <button
              type="button"
              onClick={() => setPinnedSheetOpen(true)}
              className="crystal-card w-full p-3.5 rounded-3xl flex items-center justify-between cursor-pointer active:scale-[0.98] transition-transform"
            >
              <span className="flex items-center gap-3">
                <span
                  className="w-10 h-10 rounded-2xl flex items-center justify-center text-amber-400 text-base shrink-0"
                  style={{ background: 'rgba(245, 158, 11, 0.14)' }}
                >
                  ★
                </span>
                <span className="text-left">
                  <span className="block text-sm font-bold">{t('workspace:sidebar.pinnedTitle')}</span>
                  <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:sidebar.pinnedCountMobile', { count: pinnedPages.length })}
                  </span>
                </span>
              </span>
              <span className="text-base font-bold pr-1" style={{ color: 'var(--text-muted)' }}>
                ›
              </span>
            </button>

            {/* 我的笔记本 */}
            <div>
              <div className="px-1 pb-2 flex items-center justify-between">
                <span
                  className="text-xs font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('workspace:notebook.myNotebooks', { count: notebooks.length })}
                </span>
              </div>

              {notebooks.length === 0 ? (
                <div
                  className="crystal-card rounded-3xl p-8 text-center space-y-2"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                    {t('workspace:notebook.emptyTitle')}
                  </div>
                  <div className="text-xs">{t('workspace:notebook.emptyHint')}</div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {notebooks.map((nb) => (
                    <div
                      key={nb.id}
                      className="crystal-card rounded-3xl p-4 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => void openNotebook(nb.id)}
                        className="flex-1 flex items-center gap-3.5 min-w-0 text-left cursor-pointer active:scale-[0.99] transition-transform"
                      >
                        <div
                          className="w-12 h-12 rounded-2xl flex items-center justify-center text-xl shrink-0 shadow-sm"
                          style={{
                            background: `linear-gradient(135deg, ${nb.color}2A, ${nb.color}10)`,
                            border: `1px solid ${nb.color}30`,
                          }}
                        >
                          {nb.icon}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[15px] font-extrabold truncate">{nb.name}</div>
                          <div
                            className="text-xs mt-0.5 font-mono-num"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {t('workspace:notebook.statsMobile', {
                              sections: nb.sectionCount,
                              pages: nb.pageCount,
                            })}
                          </div>
                          {nb.sectionColors.length > 0 && (
                            <div className="flex items-center gap-1 mt-2">
                              {nb.sectionColors.map((c, i) => (
                                <span
                                  key={`${nb.id}-c-${i}`}
                                  className="w-2 h-2 rounded-full"
                                  style={{ background: c }}
                                />
                              ))}
                              {nb.sectionCount > nb.sectionColors.length && (
                                <span
                                  className="text-[10px] ml-0.5"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  +{nb.sectionCount - nb.sectionColors.length}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        aria-label={t('workspace:notebook.edit')}
                        onClick={() => setNbDialog({ mode: 'edit', item: nb })}
                        className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        ⋯
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {trashPages.length > 0 && (
              <button
                type="button"
                onClick={() => setTrashSheetOpen(true)}
                className="w-full px-4 py-3 rounded-2xl flex items-center justify-between text-xs font-semibold cursor-pointer"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span>{t('workspace:sidebar.trashCountMobile', { count: trashPages.length })}</span>
                <span>›</span>
              </button>
            )}
          </div>

          {/* Centered Floating Bottom Pill CTA: + 添加笔记本 */}
          <div
            className="absolute bottom-5 inset-x-4 z-20 flex justify-center pointer-events-none"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <button
              type="button"
              onClick={() => setNbDialog({ mode: 'create' })}
              className="pointer-events-auto btn-crystal h-12 px-7 rounded-full flex items-center justify-center gap-1.5 text-sm font-bold cursor-pointer"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                <path d="M5 12h14" />
                <path d="M12 5v14" />
              </svg>
              {t('workspace:notebook.add')}
            </button>
          </div>
        </div>
      )}

      {/* ==================== L2: 分区（当前笔记本专属分区纵向列表 + 筛选） ==================== */}
      {screen === 'sections' && activeNotebook && (
        <div className="relative flex-1 flex flex-col overflow-hidden animate-crystal">
          <header className="px-3.5 pt-3 pb-2 flex items-center justify-between shrink-0">
            <button
              type="button"
              onClick={() => onScreenChange('notebooks')}
              className="flex items-center gap-1 px-3 py-2 rounded-2xl text-xs font-bold cursor-pointer active:scale-95 transition-transform"
              style={{
                background: 'var(--glass-elevated)',
                border: '1px solid var(--rim-outer)',
                color: 'var(--brand)',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="m15 18-6-6 6-6" />
              </svg>
              {t('workspace:notebook.backToNotebooks')}
            </button>
            {renderTopRightActions()}
          </header>

          <div className="px-4 pt-1 pb-2.5 flex items-center gap-2.5 shrink-0">
            <span
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-base shrink-0"
              style={{ background: `${activeNotebook.color}22` }}
            >
              {activeNotebook.icon}
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold truncate">{activeNotebook.name}</h2>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('workspace:notebook.statsMobileHeader', {
                  sections: sections.length,
                  pages: activeNotebook.pageCount,
                })}
              </div>
            </div>
          </div>

          <div className="px-4 pb-2.5 shrink-0">
            <input
              type="text"
              value={secFilter}
              onChange={(e) => setSecFilter(e.target.value)}
              placeholder={t('workspace:section.filterPlaceholder')}
              className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-soft)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex-1 overflow-y-auto px-4 pt-0.5 pb-28 space-y-2">
            {filteredSections.length === 0 ? (
              <div className="text-center py-12 text-xs" style={{ color: 'var(--text-muted)' }}>
                {secFilter.trim()
                  ? t('workspace:section.emptyFilter')
                  : t('workspace:section.emptyMobile')}
              </div>
            ) : (
              filteredSections.map((sec) => (
                <div
                  key={sec.id}
                  className="crystal-card rounded-2xl px-4 py-3 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => void openSection(sec.id)}
                    className="flex-1 flex items-center justify-between gap-3 min-w-0 text-left cursor-pointer active:scale-[0.99] transition-transform"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-2.5 h-7 rounded-full gem-facet shrink-0"
                        style={{ ['--gem-color' as string]: sec.color }}
                      />
                      <span className="text-[15px] font-bold truncate">{sec.name}</span>
                    </div>
                    <span
                      className="text-xs font-mono-num shrink-0 flex items-center gap-1"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t('workspace:page.pageCount', { count: sec.pageCount })}{' '}
                      <span className="text-sm">›</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('workspace:section.edit')}
                    onClick={() => setSecDialog({ mode: 'edit', item: sec })}
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    ⋯
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Centered Floating Bottom Pill CTA: + 添加分区 (100% belongs to current notebook) */}
          <div
            className="absolute bottom-5 inset-x-4 z-20 flex justify-center pointer-events-none"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <button
              type="button"
              onClick={() => setSecDialog({ mode: 'create' })}
              className="pointer-events-auto btn-crystal h-12 px-7 rounded-full flex items-center justify-center gap-1.5 text-sm font-bold cursor-pointer"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                <path d="M5 12h14" />
                <path d="M12 5v14" />
              </svg>
              {t('workspace:section.add')}
            </button>
          </div>
        </div>
      )}

      {/* ==================== L3: 页面（点标题快切同本分区 + 显式 ⋯ 菜单） ==================== */}
      {screen === 'pages' && activeNotebook && activeSection && (
        <div className="relative flex-1 flex flex-col overflow-hidden animate-crystal">
          <header className="px-3.5 pt-3 pb-2 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onScreenChange('sections')}
              className="flex items-center gap-1 px-3 py-2 rounded-2xl text-xs font-bold cursor-pointer active:scale-95 transition-transform max-w-[160px]"
              style={{
                background: 'var(--glass-elevated)',
                border: '1px solid var(--rim-outer)',
                color: 'var(--brand)',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="shrink-0">
                <path d="m15 18-6-6 6-6" />
              </svg>
              <span className="truncate">{activeNotebook.name}</span>
            </button>
            {renderTopRightActions()}
          </header>

          {/* Clickable Section Title -> 2-column quick switch grid */}
          <div className="px-4 pt-1 pb-2.5 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSectionGridOpen(true)}
              className="flex items-center gap-2 min-w-0 px-3 py-1.5 -ml-1 rounded-2xl cursor-pointer"
              style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
            >
              <span
                className="w-2.5 h-2.5 rounded-full gem-facet shrink-0"
                style={{ ['--gem-color' as string]: activeSection.color }}
              />
              <h2 className="text-base font-extrabold truncate">{activeSection.name}</h2>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            <span className="text-[11px] font-mono-num shrink-0" style={{ color: 'var(--text-muted)' }}>
              {t('workspace:page.pageCountLong', { count: pages.length })}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto px-3.5 pt-0.5 pb-28 space-y-2.5">
            {visiblePages.length === 0 ? (
              <div className="crystal-card rounded-3xl p-8 text-center space-y-1.5">
                <div className="text-sm font-bold">{t('workspace:page.emptySectionMobile')}</div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('workspace:page.emptySectionMobileHint')}
                </div>
              </div>
            ) : (
              visiblePages.map((p) => {
                const childCount = childCountByParent.get(p.id) ?? 0;
                const isExpanded = expandedParentIds.has(p.id);
                return (
                  <div
                    key={p.id}
                    className={`crystal-card rounded-3xl p-4 flex items-start justify-between gap-2 ${
                      p.parentPageId ? 'ml-4' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void openEditorForPage(p.id)}
                      className="flex-1 text-left min-w-0 cursor-pointer"
                    >
                      <div
                        className="text-sm font-bold leading-snug flex items-center gap-1.5"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <span className="truncate">
                          {p.parentPageId && <span className="opacity-45 mr-1">└</span>}
                          {p.title || t('workspace:page.untitled')}
                        </span>
                        {p.isPinned && <span className="text-amber-400 text-xs shrink-0">★</span>}
                      </div>
                      <div
                        className="text-xs mt-1.5 line-clamp-2 leading-relaxed"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {p.preview || t('workspace:page.emptyPreviewMobile')}
                      </div>
                      <div
                        className="text-[11px] font-mono-num mt-2.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {formatRelativeTime(p.updatedAt)}
                      </div>
                    </button>
                    <div className="flex flex-col items-end justify-between self-stretch shrink-0 gap-2">
                      <button
                        type="button"
                        aria-label={t('workspace:page.moreActionsAria')}
                        onClick={() => setActionPage(p)}
                        className="w-10 h-10 -mr-1 -mt-1 rounded-xl flex items-center justify-center shrink-0 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <circle cx="12" cy="12" r="1" />
                          <circle cx="19" cy="12" r="1" />
                          <circle cx="5" cy="12" r="1" />
                        </svg>
                      </button>
                      {childCount > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleParentExpanded(p.id);
                          }}
                          title={
                            isExpanded
                              ? t('workspace:page.collapseSubpages', { count: childCount })
                              : t('workspace:page.expandSubpages', { count: childCount })
                          }
                          aria-label={
                            isExpanded
                              ? t('workspace:page.collapseSubpages', { count: childCount })
                              : t('workspace:page.expandSubpages', { count: childCount })
                          }
                          aria-expanded={isExpanded}
                          className="h-7 px-2.5 rounded-full flex items-center gap-1 text-xs font-mono-num font-semibold shrink-0 cursor-pointer transition-colors"
                          style={{
                            background: isExpanded ? 'var(--brand-soft)' : 'var(--glass-subtle)',
                            border: `1px solid ${isExpanded ? 'var(--rim-outer)' : 'var(--border-soft)'}`,
                            color: isExpanded ? 'var(--brand)' : 'var(--text-secondary)',
                          }}
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={`transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
                          >
                            <path d="m9 18 6-6-6-6" />
                          </svg>
                          <span>{childCount}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Centered Floating Bottom Pill CTA: + 添加页面 */}
          <div
            className="absolute bottom-5 inset-x-4 z-20 flex justify-center pointer-events-none"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <button
              type="button"
              onClick={(e) => void handleMobileCreatePage(e)}
              className="pointer-events-auto btn-crystal h-12 px-7 rounded-full flex items-center justify-center gap-1.5 text-sm font-bold cursor-pointer"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                <path d="M5 12h14" />
                <path d="M12 5v14" />
              </svg>
              {t('workspace:page.add')}
            </button>
          </div>
        </div>
      )}

      {/* ==================== L4: 全屏沉浸编辑页 + 贴底拇指格式化栏 ==================== */}
      {screen === 'editor' && activePage && (
        <div className="relative flex-1 flex flex-col overflow-hidden animate-crystal">
          <header
            className="px-3 py-2.5 flex items-center justify-between shrink-0"
            style={{
              borderBottom: '1px solid var(--border-soft)',
              background: 'var(--glass-panel)',
              backdropFilter: 'blur(20px)',
            }}
          >
            <button
              type="button"
              onClick={async () => {
                await workspace.flushPendingSave();
                setMobileEditing(false);
                onScreenChange('pages');
              }}
              className="flex items-center gap-1 px-2.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
              style={{ color: 'var(--brand)', background: 'var(--brand-soft)' }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="m15 18-6-6 6-6" />
              </svg>
              <span className="max-w-[120px] truncate">{activeSection?.name || t('common:actions.back')}</span>
            </button>

            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              {mobileEditing ? (
                <>
                  <span
                    className={
                      syncStatus === 'saving'
                        ? 'text-indigo-400'
                        : syncStatus === 'dirty'
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                    }
                  >
                    ✦
                  </span>{' '}
                  {syncStatus === 'saving'
                    ? t('workspace:sync.savingShort')
                    : syncStatus === 'dirty'
                      ? t('workspace:sync.dirty')
                      : t('workspace:sync.synced')}
                </>
              ) : (
                <span>{t('workspace:sync.readonly')}</span>
              )}
            </span>

            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t('workspace:page.pinAction')}
                onClick={(e) => {
                  if (!activePage.isPinned) burstSparkles(e, softGlow);
                  void workspace.togglePinPage(activePage.id, !activePage.isPinned);
                }}
                className="w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
                style={{
                  background: 'var(--glass-subtle)',
                  color: activePage.isPinned ? '#F59E0B' : 'var(--text-muted)',
                }}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill={activePage.isPinned ? '#F59E0B' : 'none'}
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </button>
              <button
                type="button"
                aria-label={t('workspace:page.moreActionsAria')}
                onClick={() => setActionPage(activePage)}
                className="w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
                style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <circle cx="12" cy="12" r="1" />
                  <circle cx="19" cy="12" r="1" />
                  <circle cx="5" cy="12" r="1" />
                </svg>
              </button>
            </div>
          </header>

          <div
            className="flex-1 overflow-y-auto px-5 py-5 pb-24"
            style={{ background: 'var(--glass-canvas)' }}
          >
            {mobileEditing ? (
              <input
                ref={titleInputRef}
                type="text"
                maxLength={200}
                disabled={interactionLocked}
                value={activePage.title}
                onChange={(e) => workspace.updateActivePageDraft({ title: e.target.value })}
                placeholder={t('workspace:page.titlePlaceholder')}
                className="w-full text-[22px] font-extrabold bg-transparent outline-none mb-2"
                style={{ color: 'var(--text-primary)' }}
              />
            ) : (
              <h1
                className="w-full text-[22px] font-extrabold mb-2 break-words"
                style={{ color: 'var(--text-primary)' }}
              >
                {activePage.title || t('workspace:page.untitled')}
              </h1>
            )}
            <div
              className="flex items-center gap-2 text-[11px] mb-4 pb-3"
              style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-soft)' }}
            >
              <span className="font-mono-num">{formatRelativeTime(activePage.updatedAt)}</span>
              <span>·</span>
              {activeSection && (
                <span
                  className="px-2 py-0.5 rounded-full font-semibold"
                  style={{
                    background: `${activeSection.color}1D`,
                    color: activeSection.color,
                  }}
                >
                  {activeSection.name}
                </span>
              )}
            </div>
            <NoteEditor
              key={activePage.id}
              pageId={activePage.id}
              contentJson={activePage.contentJson}
              contentText={activePage.contentText}
              remoteRevision={remoteRevision}
              attachmentRevision={attachmentRevision}
              variant="mobile"
              softGlow={softGlow}
              editable={mobileEditing && !interactionLocked}
              attachmentLabelMode={attachmentLabelMode}
              onChange={(payload) => workspace.updateActivePageDraft(payload)}
              onBlurSave={() => void workspace.flushPendingSave()}
              onDoneEditing={() => setMobileEditing(false)}
              onToast={onToast}
            />
          </div>

          {!mobileEditing && (
            <button
              type="button"
              onClick={() => setMobileEditing(true)}
              className="btn-crystal fixed right-5 z-30 flex items-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold cursor-pointer"
              style={{ bottom: 'max(1.25rem, calc(env(safe-area-inset-bottom) + 0.75rem))' }}
              aria-label={t('workspace:page.editPageAria')}
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>{t('common:actions.edit')}</span>
            </button>
          )}
        </div>
      )}

      {/* ==================== Bottom Sheet: 2-Column Section Quick Switch ==================== */}
      {sectionGridOpen && activeNotebook && (
        <div
          onClick={() => setSectionGridOpen(false)}
          className="fixed inset-0 z-40 flex items-end"
          style={{ background: 'rgba(10, 15, 35, 0.42)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="crystal-card w-full max-h-[78dvh] rounded-t-[30px] p-5 pb-8 flex flex-col animate-crystal"
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-3 opacity-30" style={{ background: 'var(--text-muted)' }} />
            <div className="flex items-center justify-between mb-3">
              <div>
                <div className="text-sm font-extrabold">{t('workspace:section.quickSwitchTitle')}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {activeNotebook.icon} {activeNotebook.name} ·{' '}
                  {t('workspace:section.quickSwitchCount', { count: sections.length })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSectionGridOpen(false);
                  setSecDialog({ mode: 'create' });
                }}
                className="text-xs font-bold px-3 py-1.5 rounded-xl cursor-pointer"
                style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                {t('workspace:section.addButton')}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 overflow-y-auto py-1">
              {sections.map((sec) => {
                const isActive = sec.id === activeSection?.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => {
                      setSectionGridOpen(false);
                      void workspace.loadSectionPages(sec.id);
                    }}
                    className="p-3.5 rounded-2xl text-left cursor-pointer active:scale-95 transition-transform"
                    style={{
                      background: isActive ? 'var(--brand-soft)' : 'var(--glass-subtle)',
                      border: `1px solid ${isActive ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span
                        className="w-3 h-3 rounded-full gem-facet"
                        style={{ ['--gem-color' as string]: sec.color }}
                      />
                      <span className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                        {t('workspace:page.pageCount', { count: sec.pageCount })}
                      </span>
                    </div>
                    <div className="text-xs font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                      {sec.name}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ==================== Bottom Sheet: Pinned Pages ==================== */}
      {pinnedSheetOpen && (
        <div
          onClick={() => setPinnedSheetOpen(false)}
          className="fixed inset-0 z-40 flex items-end"
          style={{ background: 'rgba(10, 15, 35, 0.42)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="crystal-card w-full max-h-[75dvh] rounded-t-[30px] p-5 pb-8 flex flex-col animate-crystal"
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-3 opacity-30" style={{ background: 'var(--text-muted)' }} />
            <div className="text-sm font-extrabold mb-3">{t('workspace:sidebar.pinnedSheetTitle')}</div>
            <div className="space-y-2 overflow-y-auto">
              {pinnedPages.length === 0 ? (
                <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('workspace:sidebar.pinnedEmpty')}
                </div>
              ) : (
                pinnedPages.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={async () => {
                      setPinnedSheetOpen(false);
                      await workspace.jumpToPage(p.notebookId, p.sectionId, p.id);
                      onScreenChange('editor');
                    }}
                    className="w-full p-3.5 rounded-2xl text-left cursor-pointer"
                    style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
                  >
                    <div className="text-sm font-bold truncate">{p.title || t('workspace:page.untitled')}</div>
                    <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                      {p.notebookIcon} {p.notebookName} › {p.sectionName}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== Bottom Sheet: Trash ==================== */}
      {trashSheetOpen && (
        <div
          onClick={() => setTrashSheetOpen(false)}
          className="fixed inset-0 z-40 flex items-end"
          style={{ background: 'rgba(10, 15, 35, 0.42)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="crystal-card w-full max-h-[75dvh] rounded-t-[30px] p-5 pb-8 flex flex-col animate-crystal"
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-3 opacity-30" style={{ background: 'var(--text-muted)' }} />
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-extrabold">
                {t('workspace:sidebar.trashTitle', { count: trashPages.length })}
              </span>
              {trashPages.length > 0 && (
                <button
                  type="button"
                  onClick={() => void workspace.emptyTrash()}
                  className="text-xs font-bold text-rose-500 cursor-pointer"
                >
                  {t('workspace:sidebar.emptyTrashFull')}
                </button>
              )}
            </div>
            <div className="space-y-2 overflow-y-auto">
              {trashPages.length === 0 ? (
                <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('workspace:sidebar.trashEmpty')}
                </div>
              ) : (
                trashPages.map((p) => (
                  <div
                    key={p.id}
                    className="p-3.5 rounded-2xl space-y-2"
                    style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
                  >
                    <div>
                      <div className="text-sm font-bold truncate">{p.title || t('workspace:page.untitled')}</div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                        {p.notebookIcon} {p.notebookName} › {p.sectionName}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void workspace.restorePage(p.id)}
                        className="flex-1 py-2 rounded-xl text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                      >
                        {t('workspace:sidebar.restorePage')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void workspace.permanentDeletePage(p.id)}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold text-rose-500 cursor-pointer"
                        style={{ background: 'rgba(244, 63, 94, 0.10)' }}
                      >
                        {t('workspace:sidebar.deletePermanently')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== Bottom Sheet: Page Actions (⋯) ==================== */}
      {actionPage && (
        <div
          onClick={() => setActionPage(null)}
          className="fixed inset-0 z-40 flex items-end"
          style={{ background: 'rgba(10, 15, 35, 0.42)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="crystal-card w-full rounded-t-[30px] p-5 pb-8 space-y-2 animate-crystal"
            // Up to eight actions: on short (e.g. landscape) screens the sheet scrolls instead of
            // pushing the top ones off screen. Inline, so it wins over .crystal-card's overflow.
            style={{ maxHeight: '85vh', overflowY: 'auto', overscrollBehavior: 'contain' }}
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-2 opacity-30" style={{ background: 'var(--text-muted)' }} />
            <div
              className="text-xs font-bold truncate pb-2"
              style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-soft)' }}
            >
              {actionPage.title || t('workspace:page.untitled')}
            </div>
            <button
              type="button"
              onClick={(e) => {
                const target = actionPage;
                setActionPage(null);
                void handleMobileAddSubpage(e, target);
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {t('workspace:page.addSubpageMenu')}
            </button>
            <button
              type="button"
              onClick={(e) => {
                const target = actionPage;
                setActionPage(null);
                if (!target.isPinned) burstSparkles(e, softGlow);
                void workspace.togglePinPage(target.id, !target.isPinned);
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {actionPage.isPinned
                ? t('workspace:page.unpinMenu')
                : t('workspace:page.pinMenuToggleMobile')}
            </button>
            <button
              type="button"
              onClick={(e) => {
                const target = actionPage;
                setActionPage(null);
                void handleMobileCopyContent(target, e);
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {t('workspace:page.copyContentMenuMobile')}
            </button>
            <button
              type="button"
              onClick={(e) => {
                const target = actionPage;
                setActionPage(null);
                void handleMobileExportMarkdown(target, e);
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {t('workspace:page.exportMdMenuMobile')}
            </button>
            <button
              type="button"
              onClick={async () => {
                const target = actionPage;
                setActionPage(null);
                let draftUnsavedWarning = false;
                if (activePage?.id === target.id) {
                  if (workspace.remoteConflict) {
                    draftUnsavedWarning = true;
                  } else {
                    const outcome = await workspace.flushPendingSave();
                    if (outcome === 'auth_expired') {
                      return;
                    }
                    if (outcome !== 'saved') {
                      draftUnsavedWarning = true;
                    }
                  }
                }
                setShareDialogState({ page: target, draftUnsavedWarning });
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {t('workspace:page.shareMenuMobile')}
            </button>
            {pageNesting.pageIds.has(actionPage.id) &&
              (isNestedPage(actionPage, pageNesting.pageIds) ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = actionPage;
                    setActionPage(null);
                    void handleMovePage(target.id, { parentPageId: null });
                  }}
                  className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
                  style={{ background: 'var(--glass-subtle)' }}
                >
                  {t('workspace:page.promoteMenu')}
                </button>
              ) : (
                pageNesting.topLevelCount > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = actionPage;
                      setActionPage(null);
                      setMoveDialog({ page: target, initialSectionId: target.sectionId });
                    }}
                    className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
                    style={{ background: 'var(--glass-subtle)' }}
                  >
                    {t('workspace:page.makeSubpageMenu')}
                  </button>
                )
              ))}
            <button
              type="button"
              onClick={() => {
                const target = actionPage;
                setActionPage(null);
                setMoveDialog({ page: target });
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              {t('workspace:page.moveMenu')}
            </button>
            <button
              type="button"
              onClick={async () => {
                const target = actionPage;
                setActionPage(null);
                await workspace.softDeletePage(target.id);
                if (screen === 'editor') onScreenChange('pages');
              }}
              className="w-full text-left p-3.5 rounded-2xl text-sm font-semibold text-rose-500 cursor-pointer"
              style={{ background: 'rgba(244, 63, 94, 0.08)' }}
            >
              {t('workspace:page.moveToTrashMenu')}
            </button>
          </div>
        </div>
      )}

      {/* ==================== Bottom Sheet: User Menu ==================== */}
      {userSheetOpen && (
        <div
          onClick={() => setUserSheetOpen(false)}
          className="fixed inset-0 z-40 flex items-end"
          style={{ background: 'rgba(10, 15, 35, 0.42)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="crystal-card w-full rounded-t-[30px] p-5 pb-8 space-y-2 animate-crystal"
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-2 opacity-30" style={{ background: 'var(--text-muted)' }} />
            <div
              className="flex items-center gap-3 pb-3 mb-1"
              style={{ borderBottom: '1px solid var(--border-soft)' }}
            >
              <div className="w-11 h-11 rounded-2xl btn-crystal flex items-center justify-center font-bold">
                {user.displayName.slice(0, 1)}
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold flex items-center gap-2">
                  {user.displayName}
                  <span
                    className="text-[10px] px-2 py-0.5 rounded-md"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {user.role === 'admin'
                      ? t('workspace:sidebar.roleAdmin')
                      : t('workspace:sidebar.roleMember')}
                  </span>
                </div>
                <div className="text-xs font-mono-num truncate" style={{ color: 'var(--text-muted)' }}>
                  {user.username}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setUserSheetOpen(false);
                onOpenSettings();
              }}
              className="w-full flex items-center justify-between p-3.5 rounded-2xl text-sm font-bold cursor-pointer"
              style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
            >
              <span>⚙️ {t('workspace:sidebar.settings')}</span>
              <span>›</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setUserSheetOpen(false);
                setTrashSheetOpen(true);
              }}
              className="w-full flex items-center justify-between p-3.5 rounded-2xl text-sm font-semibold cursor-pointer"
              style={{ background: 'var(--glass-subtle)' }}
            >
              <span>{t('workspace:sidebar.trashShort')}</span>
              <span className="text-xs font-mono-num" style={{ color: 'var(--text-muted)' }}>
                {trashPages.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setUserSheetOpen(false);
                onLogout();
              }}
              className="w-full p-3.5 rounded-2xl text-sm font-semibold text-rose-500 cursor-pointer text-center"
              style={{ background: 'rgba(244, 63, 94, 0.08)' }}
            >
              {t('workspace:sidebar.logout')}
            </button>
          </div>
        </div>
      )}

      {/* Dialogs */}
      {nbDialog && (
        <NotebookDialog
          mode={nbDialog.mode}
          initial={nbDialog.item}
          defaultColor={GEM_COLORS[notebooks.length % GEM_COLORS.length]}
          onClose={() => setNbDialog(null)}
          onSubmit={async (data) => {
            if (nbDialog.mode === 'create') {
              await workspace.createNotebook(data);
            } else if (nbDialog.item) {
              await workspace.updateNotebook(nbDialog.item.id, data);
            }
          }}
          onDelete={
            nbDialog.mode === 'edit' && nbDialog.item
              ? async () => {
                  await workspace.deleteNotebook(nbDialog.item!.id);
                  onScreenChange('notebooks');
                }
              : undefined
          }
        />
      )}

      {secDialog && activeNotebook && (
        <SectionDialog
          mode={secDialog.mode}
          notebookName={activeNotebook.name}
          initial={secDialog.item}
          defaultColor={GEM_COLORS[sections.length % GEM_COLORS.length]}
          onClose={() => setSecDialog(null)}
          onSubmit={async (data) => {
            if (secDialog.mode === 'create') {
              await workspace.createSection(activeNotebook.id, data);
            } else if (secDialog.item) {
              await workspace.updateSection(secDialog.item.id, data);
            }
          }}
          onDelete={
            secDialog.mode === 'edit' && secDialog.item
              ? async () => {
                  await workspace.deleteSection(secDialog.item!.id);
                }
              : undefined
          }
        />
      )}

      {moveDialog && (
        <MovePageModal
          page={moveDialog.page}
          childCount={
            pageNesting.pageIds.has(moveDialog.page.id)
              ? (childCountByParent.get(moveDialog.page.id) ?? 0)
              : 0
          }
          notebooks={notebooks}
          allSections={allSections}
          initialSectionId={moveDialog.initialSectionId}
          loadSectionPages={loadSectionPages}
          onClose={() => setMoveDialog(null)}
          onMove={(target) => handleMovePage(moveDialog.page.id, target)}
        />
      )}

      {shareDialogState && (
        <SharePageModal
          pageId={shareDialogState.page.id}
          pageTitle={shareDialogState.page.title}
          draftUnsavedWarning={shareDialogState.draftUnsavedWarning}
          shareChangeSeq={
            workspace.shareChangeEvent.pageId === null ||
            workspace.shareChangeEvent.pageId === shareDialogState.page.id
              ? workspace.shareChangeEvent.seq
              : 0
          }
          shareProbeSeq={workspace.shareProbeSeq}
          onShareChanged={commitActivePageShare}
          onShareUnknown={markActivePageShareUnknown}
          onClose={() => setShareDialogState(null)}
          onToast={onToast}
        />
      )}
    </div>
  );
}
