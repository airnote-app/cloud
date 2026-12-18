import { type DragEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
import { burstSparkles } from '@client/utils/effects';
import {
  buildPageMarkdownDocument,
  copyTextToClipboard,
  downloadTextFile,
  sanitizeMarkdownFilename,
  tiptapJsonToMarkdown,
} from '@client/utils/markdown';
import {
  type PageDropPlan,
  type PageDropZone,
  buildPageNestingInfo,
  buildPageTreeState,
  computePageDrop,
  computePageDropAtEnd,
  computeReorderedPageIdsForStep,
  getPageDropIndicator,
  getPageDropZone,
  isNestedPage,
  loadExpandedParentIds,
  saveExpandedParentIds,
} from '@client/utils/pageTree';

type ListViewMode = 'section' | 'pinned' | 'trash';

/** dragOverPage id for the empty space below the last page row */
const PAGE_LIST_END = '__page-list-end__';

interface DesktopWorkspaceProps {
  user: AuthUser;
  workspace: WorkspaceController;
  softGlow: boolean;
  interactionLocked?: boolean;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  onToast: (message: string) => void;
}

export function DesktopWorkspace({
  user,
  workspace,
  softGlow,
  interactionLocked = false,
  onOpenSearch,
  onOpenSettings,
  onLogout,
  onToast,
}: DesktopWorkspaceProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [focusMode, setFocusMode] = useState(false);
  const [notebookColCollapsed, setNotebookColCollapsed] = useState<boolean>(
    () => localStorage.getItem('airnote-nb-collapsed') === '1',
  );
  const [listMode, setListMode] = useState<ListViewMode>('section');
  const [pageFilter, setPageFilter] = useState('');
  const [expandedParentIds, setExpandedParentIds] = useState<Set<string>>(() =>
    loadExpandedParentIds(),
  );
  const [nbPopoverOpen, setNbPopoverOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [openPageMenuId, setOpenPageMenuId] = useState<string | null>(null);

  // Drag-and-drop state for sections & pages
  const [dragSecId, setDragSecId] = useState<string | null>(null);
  const [dragOverSec, setDragOverSec] = useState<{ id: string; pos: 'before' | 'after' } | null>(
    null,
  );
  const [dragPageId, setDragPageId] = useState<string | null>(null);
  const [dragOverPage, setDragOverPage] = useState<{
    id: string;
    zone: PageDropZone;
    plan: PageDropPlan | null;
    /** The page list the plan was computed from: a realtime refresh makes it stale */
    source: PageSummary[];
  } | null>(null);

  const toggleNotebookColumn = () => {
    setNotebookColCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('airnote-nb-collapsed', next ? '1' : '0');
      return next;
    });
  };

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

  // Dialogs
  const [nbDialog, setNbDialog] = useState<{ mode: 'create' | 'edit'; item?: NotebookItem } | null>(
    null,
  );
  const [secDialog, setSecDialog] = useState<{
    mode: 'create' | 'edit';
    item?: SectionItem;
  } | null>(null);
  const [moveDialog, setMoveDialog] = useState<{
    page: PageSummary;
    initialSectionId?: string;
  } | null>(null);
  const [shareDialogState, setShareDialogState] = useState<{
    page: PageSummary;
    draftUnsavedWarning: boolean;
  } | null>(null);

  const openShareModal = useCallback(
    async (target: PageSummary) => {
      let draftUnsavedWarning = false;
      if (workspace.activePage?.id === target.id) {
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
    },
    [workspace],
  );

  const titleInputRef = useRef<HTMLInputElement | null>(null);

  // Close popovers on outside click
  useEffect(() => {
    const closeAll = () => {
      setNbPopoverOpen(false);
      setUserMenuOpen(false);
      setOpenPageMenuId(null);
    };
    window.addEventListener('click', closeAll);
    return () => window.removeEventListener('click', closeAll);
  }, []);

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

  // Clear desktop title focus marker when switching pages or unmounting
  useEffect(() => {
    setEditorActive('desktop-title', false);
    return () => setEditorActive('desktop-title', false);
  }, [activePage?.id, setEditorActive]);

  // Auto-expand parent when navigating to a subpage (e.g. via search, pinned, or creation)
  useEffect(() => {
    if (activePage?.parentPageId) {
      ensureParentExpanded(activePage.parentPageId);
    }
  }, [activePage?.id, activePage?.parentPageId, ensureParentExpanded]);

  const isFilteringPages = Boolean(pageFilter.trim());
  const { childCountByParent, visiblePages } = useMemo(
    () => buildPageTreeState(pages, expandedParentIds, pageFilter),
    [pages, expandedParentIds, pageFilter],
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
    if (res?.page.parentPageId) ensureParentExpanded(res.page.parentPageId);
  };

  const handleAddPage = async (e: MouseEvent) => {
    if (!activeSection) return;
    setListMode('section');
    burstSparkles(e, softGlow);
    const created = await workspace.createPage(activeSection.id, null);
    if (created) {
      window.setTimeout(() => titleInputRef.current?.focus(), 60);
    }
  };

  const handleAddSubpage = async (e: MouseEvent, parentId?: string) => {
    const targetParentId = parentId ?? activePage?.id;
    if (!activeSection || !targetParentId) return;
    setListMode('section');
    burstSparkles(e, softGlow);
    const created = await workspace.createPage(activeSection.id, targetParentId);
    if (created) {
      ensureParentExpanded(created.parentPageId ?? targetParentId);
      window.setTimeout(() => titleInputRef.current?.focus(), 60);
    }
  };

  const moveSectionOrder = async (index: number, delta: -1 | 1) => {
    if (!activeNotebook) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= sections.length) return;
    const ids = sections.map((s) => s.id);
    [ids[index], ids[targetIdx]] = [ids[targetIdx], ids[index]];
    await workspace.reorderSections(activeNotebook.id, ids);
  };

  const movePageOrder = async (pageId: string, delta: -1 | 1) => {
    if (!activeSection) return;
    const nextIds = computeReorderedPageIdsForStep(pages, pageId, delta);
    if (!nextIds) return;
    await workspace.reorderPages(activeSection.id, nextIds);
  };

  const handleSectionDragStart = (e: DragEvent, secId: string) => {
    setDragSecId(secId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', secId);
  };

  const handleSectionDragOver = (e: DragEvent, targetId: string) => {
    if (!dragSecId || dragSecId === targetId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const pos: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDragOverSec((prev) =>
      prev && prev.id === targetId && prev.pos === pos ? prev : { id: targetId, pos },
    );
  };

  const handleSectionDrop = async (e: DragEvent, targetId: string) => {
    e.preventDefault();
    if (!activeNotebook || !dragSecId || dragSecId === targetId) {
      setDragSecId(null);
      setDragOverSec(null);
      return;
    }
    const pos = dragOverSec?.id === targetId ? dragOverSec.pos : 'after';
    const ids = sections.map((s) => s.id).filter((id) => id !== dragSecId);
    const targetIdx = ids.indexOf(targetId);
    if (targetIdx === -1) {
      setDragSecId(null);
      setDragOverSec(null);
      return;
    }
    const insertIdx = pos === 'before' ? targetIdx : targetIdx + 1;
    ids.splice(insertIdx, 0, dragSecId);
    setDragSecId(null);
    setDragOverSec(null);
    await workspace.reorderSections(activeNotebook.id, ids);
  };

  const handlePageDragStart = (e: DragEvent, pageId: string) => {
    if (pageFilter.trim()) return;
    setDragPageId(pageId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', pageId);
  };

  const handlePageDragOver = (e: DragEvent, targetId: string) => {
    if (!dragPageId || pageFilter.trim()) return;
    if (dragPageId === targetId) {
      if (dragOverPage) setDragOverPage(null);
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const zone = getPageDropZone(e.clientY - rect.top, rect.height);
    const current =
      dragOverPage &&
      dragOverPage.id === targetId &&
      dragOverPage.zone === zone &&
      dragOverPage.source === pages
        ? dragOverPage
        : {
            id: targetId,
            zone,
            plan: computePageDrop(pages, dragPageId, targetId, zone, expandedParentIds),
            source: pages,
          };
    if (current !== dragOverPage) setDragOverPage(current);
    // Leaving the default in place shows the "not allowed" cursor for drops that do nothing
    if (!current.plan) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const isOverPageRow = (e: DragEvent) =>
    (e.target as HTMLElement | null)?.closest?.('[data-page-row]') != null;

  // List area outside the rows. Below the last row: drop to make the page the last
  // top-level page. In the small gaps between rows: keep the row target last shown.
  const handlePageListDragOver = (e: DragEvent) => {
    if (!dragPageId || pageFilter.trim() || isOverPageRow(e)) return;
    const rows = (e.currentTarget as HTMLElement).querySelectorAll('[data-page-row]');
    const lastRow = rows[rows.length - 1];
    const belowRows = !lastRow || e.clientY > lastRow.getBoundingClientRect().bottom;
    let current = dragOverPage;
    if (belowRows && (dragOverPage?.id !== PAGE_LIST_END || dragOverPage.source !== pages)) {
      current = {
        id: PAGE_LIST_END,
        zone: 'after',
        plan: computePageDropAtEnd(pages, dragPageId),
        source: pages,
      };
      setDragOverPage(current);
    }
    if (!current?.plan) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handlePageListDragLeave = (e: DragEvent) => {
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
    setDragOverPage(null);
  };

  const handlePageListDrop = (e: DragEvent) => {
    if (isOverPageRow(e) || !dragOverPage) return;
    void handlePageDrop(e, dragOverPage.id);
  };

  const handlePageDrop = async (e: DragEvent, targetId: string, releaseZone?: PageDropZone) => {
    e.preventDefault();
    const dragId = dragPageId;
    const over = dragOverPage;
    setDragPageId(null);
    setDragOverPage(null);
    if (!activeSection || !dragId || pageFilter.trim() || dragId === targetId) return;
    // A drop in the list area (end zone, or a gap between rows) acts on the target last shown
    if (!releaseZone && over?.id !== targetId) return;
    const zone = releaseZone ?? over?.zone;
    if (!zone) return;
    // Plan again from the current list and release point: either may differ from the last hover
    const plan =
      targetId === PAGE_LIST_END
        ? computePageDropAtEnd(pages, dragId)
        : computePageDrop(pages, dragId, targetId, zone, expandedParentIds);
    if (!plan) return;
    if (plan.kind === 'reorder') {
      await workspace.reorderPages(activeSection.id, plan.orderedIds);
      return;
    }
    if (plan.target.parentPageId) ensureParentExpanded(plan.target.parentPageId);
    await workspace.movePage(dragId, plan.target, { optimisticPages: plan.pages });
  };

  const handleCopyEditorContent = async (evt: MouseEvent) => {
    if (!activePage) return;
    const md = tiptapJsonToMarkdown(activePage.contentJson, activePage.contentText);
    const textToCopy = md || activePage.contentText || '';
    if (!textToCopy.trim()) {
      onToast(t('workspace:toast.editorEmpty'));
      return;
    }
    const ok = await copyTextToClipboard(textToCopy);
    if (ok) {
      burstSparkles(evt, softGlow);
      onToast(t('workspace:toast.copiedEditorContent'));
    } else {
      onToast(t('workspace:toast.copyPermissionError'));
    }
  };

  const handleExportPageMarkdown = async (pageId: string, evt?: MouseEvent) => {
    const expectedUserId = user.id;
    try {
      let detail = activePage && activePage.id === pageId ? activePage : null;
      if (!detail) {
        const res = await notesApi.getPage(pageId);
        detail = res.page;
      }
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) {
        return;
      }
      const untitled = t('workspace:page.untitled');
      const mdDoc = buildPageMarkdownDocument(detail, untitled);
      const filename = sanitizeMarkdownFilename(detail.title, untitled);
      downloadTextFile(filename, mdDoc);
      if (evt) burstSparkles(evt, softGlow);
      onToast(t('workspace:toast.markdownExported', { filename }));
      pushAppNotification({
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
        titleKey: 'notifications:items.markdownExportFailedTitle',
        bodyKey: 'notifications:items.markdownExportFailedBody',
        category: 'backup',
        severity: 'critical',
        dedupeKey: `backup:md:${pageId}`,
        persist: false,
        expectedUserId,
      });
    }
  };

  const syncBadge =
    syncStatus === 'saving'
      ? { dot: 'text-indigo-400', label: t('workspace:sync.saving') }
      : syncStatus === 'dirty'
        ? { dot: 'text-amber-400', label: t('workspace:sync.dirty') }
        : syncStatus === 'error'
          ? { dot: 'text-rose-500', label: t('workspace:sync.error') }
          : { dot: 'text-emerald-400', label: t('workspace:sync.synced') };

  return (
    <main
      className={`hidden md:flex relative z-10 flex-1 h-[100dvh] overflow-hidden p-3 gap-3${interactionLocked ? ' pointer-events-none select-none opacity-85' : ''}`}
      aria-busy={interactionLocked || undefined}
    >
      {/* ==================== Left Column: Notebooks & Sections ==================== */}
      {!focusMode && !notebookColCollapsed && (
        <aside className="crystal-panel specular-track w-[256px] shrink-0 rounded-3xl flex flex-col h-full">
          {/* Top Brand + ⌘K Search + Collapse Notebook Column */}
          <div className="px-4 pt-4 pb-2 flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <BrandLogo size="sm" />
              <span className="font-extrabold text-[15px] tracking-tight truncate">AirNote</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onOpenSearch}
                className="px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer flex items-center gap-1"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:sidebar.globalSearchTitle')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <span className="font-mono-num text-[10px]">⌘K</span>
              </button>
              <button
                type="button"
                onClick={toggleNotebookColumn}
                className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors hover:bg-black/5"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:sidebar.collapseNotebooks')}
                aria-label={t('workspace:sidebar.collapseNotebooks')}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="m11 17-5-5 5-5" />
                  <path d="m18 17-5-5 5-5" />
                </svg>
              </button>
            </div>
          </div>

          {/* Notebook Dropdown Switcher (floating popover, never expands sidebar!) */}
          <div className="px-3 py-2 relative z-30 shrink-0">
            {activeNotebook ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setUserMenuOpen(false);
                  setNbPopoverOpen((prev) => !prev);
                }}
                className="w-full flex items-center justify-between p-2.5 rounded-2xl cursor-pointer transition-all"
                style={{
                  background: 'var(--glass-active)',
                  border: '1px solid var(--rim-outer)',
                  boxShadow: '0 6px 18px -6px rgba(99, 102, 241, 0.16)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-8 h-8 rounded-xl flex items-center justify-center text-sm shrink-0"
                    style={{ background: `${activeNotebook.color}20` }}
                  >
                    {activeNotebook.icon}
                  </span>
                  <div className="text-left min-w-0">
                    <div className="text-[13px] font-bold truncate">{activeNotebook.name}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('workspace:notebook.stats', {
                        sections: activeNotebook.sectionCount,
                        pages: activeNotebook.pageCount,
                      })}
                    </div>
                  </div>
                </div>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <path d="m7 15 5 5 5-5" />
                  <path d="m7 9 5-5 5 5" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setNbDialog({
                    mode: 'create',
                  })
                }
                className="btn-crystal w-full py-2.5 rounded-2xl text-xs font-bold cursor-pointer"
              >
                {t('workspace:notebook.addButton')}
              </button>
            )}

            {nbPopoverOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-3 right-3 top-full mt-1.5 crystal-popover rounded-2xl p-2 z-50 animate-crystal"
              >
                <div
                  className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('workspace:notebook.switchHeader')}
                </div>
                <div className="space-y-1 my-1 max-h-52 overflow-y-auto">
                  {notebooks.map((nb) => {
                    const isActive = nb.id === activeNotebook?.id;
                    return (
                      <div
                        key={nb.id}
                        className="group flex items-center justify-between gap-1 rounded-xl px-2 py-1.5 transition-colors"
                        style={{ background: isActive ? 'var(--brand-soft)' : 'transparent' }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setNbPopoverOpen(false);
                            setListMode('section');
                            void workspace.selectNotebook(nb.id);
                          }}
                          className="flex-1 flex items-center gap-2 min-w-0 text-left cursor-pointer"
                        >
                          <span>{nb.icon}</span>
                          <span
                            className="text-xs font-semibold truncate"
                            style={{ color: isActive ? 'var(--brand)' : 'var(--text-primary)' }}
                          >
                            {nb.name}
                          </span>
                        </button>
                        <span className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                          {nb.sectionCount}
                        </span>
                        <button
                          type="button"
                          title={t('workspace:notebook.edit')}
                          onClick={() => {
                            setNbPopoverOpen(false);
                            setNbDialog({ mode: 'edit', item: nb });
                          }}
                          className="opacity-60 hover:opacity-100 px-1 text-[11px] cursor-pointer"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          ✎
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="pt-1.5 mt-1.5" style={{ borderTop: '1px solid var(--border-soft)' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setNbPopoverOpen(false);
                      setNbDialog({ mode: 'create' });
                    }}
                    className="w-full py-2 rounded-xl text-xs font-semibold cursor-pointer"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {t('workspace:notebook.addButton')}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quick Views: Pinned & Trash */}
          <div className="px-3 pb-1.5 grid grid-cols-2 gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setListMode((m) => (m === 'pinned' ? 'section' : 'pinned'))}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer transition-all"
              style={{
                background: listMode === 'pinned' ? 'var(--brand-soft)' : 'var(--glass-subtle)',
                color: listMode === 'pinned' ? 'var(--brand)' : 'var(--text-secondary)',
                border: '1px solid var(--border-soft)',
              }}
            >
              <span>{t('workspace:sidebar.pinnedShort')}</span>
              <span className="font-mono-num">{pinnedPages.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setListMode((m) => (m === 'trash' ? 'section' : 'trash'))}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer transition-all"
              style={{
                background: listMode === 'trash' ? 'rgba(244, 63, 94, 0.12)' : 'var(--glass-subtle)',
                color: listMode === 'trash' ? '#f43f5e' : 'var(--text-secondary)',
                border: '1px solid var(--border-soft)',
              }}
            >
              <span>{t('workspace:sidebar.trashShort')}</span>
              <span className="font-mono-num">{trashPages.length}</span>
            </button>
          </div>

          {/* Sections Header */}
          <div className="px-4 pt-2 pb-1.5 flex items-center justify-between shrink-0">
            <span
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('workspace:section.header', { count: sections.length })}
            </span>
            <button
              type="button"
              disabled={!activeNotebook}
              onClick={() => setSecDialog({ mode: 'create' })}
              className="text-[11px] font-semibold px-2 py-0.5 rounded-lg cursor-pointer disabled:opacity-40"
              style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
            >
              {t('workspace:section.addButton')}
            </button>
          </div>

          {/* Sections List */}
          <div className="flex-1 overflow-y-auto px-2.5 space-y-1 pb-3">
            {sections.length === 0 ? (
              <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
                {activeNotebook
                  ? t('workspace:section.emptyWithNotebook')
                  : t('workspace:section.emptyWithoutNotebook')}
              </div>
            ) : (
              sections.map((sec, idx) => {
                const isActive = listMode === 'section' && sec.id === activeSection?.id;
                const isDragging = dragSecId === sec.id;
                const dropPos = dragOverSec?.id === sec.id ? dragOverSec.pos : null;
                return (
                  <div
                    key={sec.id}
                    draggable
                    onDragStart={(e) => handleSectionDragStart(e, sec.id)}
                    onDragOver={(e) => handleSectionDragOver(e, sec.id)}
                    onDragLeave={() =>
                      setDragOverSec((prev) => (prev?.id === sec.id ? null : prev))
                    }
                    onDrop={(e) => void handleSectionDrop(e, sec.id)}
                    onDragEnd={() => {
                      setDragSecId(null);
                      setDragOverSec(null);
                    }}
                    className={`relative group flex items-center justify-between px-2.5 py-2 rounded-2xl transition-all cursor-grab active:cursor-grabbing ${
                      isDragging ? 'opacity-40 scale-[0.98]' : ''
                    }`}
                    style={{
                      background: isActive ? 'var(--glass-active)' : 'transparent',
                      border: `1px solid ${isActive ? 'var(--rim-outer)' : 'transparent'}`,
                      boxShadow: isActive ? `0 8px 18px -8px ${sec.color}50` : 'none',
                    }}
                  >
                    {dropPos === 'before' && (
                      <div
                        className="pointer-events-none absolute left-2 right-2 -top-[2px] h-[2px] rounded-full"
                        style={{ background: 'var(--brand)' }}
                      />
                    )}
                    {dropPos === 'after' && (
                      <div
                        className="pointer-events-none absolute left-2 right-2 -bottom-[2px] h-[2px] rounded-full"
                        style={{ background: 'var(--brand)' }}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setListMode('section');
                        void workspace.loadSectionPages(sec.id);
                      }}
                      className="flex-1 flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                    >
                      <span
                        className="w-2.5 h-4 rounded-full shrink-0 gem-facet"
                        style={{ ['--gem-color' as string]: sec.color }}
                      />
                      <span
                        className={`text-[13px] truncate ${isActive ? 'font-bold' : 'font-medium'}`}
                        style={{ color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                      >
                        {sec.name}
                      </span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <div className="hidden group-hover:flex items-center gap-0.5">
                        {idx > 0 && (
                          <button
                            type="button"
                            title={t('workspace:page.moveUp')}
                            onClick={() => void moveSectionOrder(idx, -1)}
                            className="w-5 h-5 rounded text-[10px] cursor-pointer hover:bg-black/5"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            ↑
                          </button>
                        )}
                        {idx < sections.length - 1 && (
                          <button
                            type="button"
                            title={t('workspace:page.moveDown')}
                            onClick={() => void moveSectionOrder(idx, 1)}
                            className="w-5 h-5 rounded text-[10px] cursor-pointer hover:bg-black/5"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            ↓
                          </button>
                        )}
                        <button
                          type="button"
                          title={t('workspace:section.edit')}
                          onClick={() => setSecDialog({ mode: 'edit', item: sec })}
                          className="w-5 h-5 rounded text-[10px] cursor-pointer hover:bg-black/5"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          ✎
                        </button>
                      </div>
                      <span
                        className="text-[11px] font-mono-num group-hover:hidden"
                        style={{ color: isActive ? sec.color : 'var(--text-muted)' }}
                      >
                        {sec.pageCount}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom User Profile Bar + Floating Menu */}
          <div
            className="p-3 mt-auto relative z-30 shrink-0"
            style={{ borderTop: '1px solid var(--border-soft)' }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setNbPopoverOpen(false);
                setUserMenuOpen((prev) => !prev);
              }}
              className="w-full flex items-center justify-between p-2 rounded-2xl cursor-pointer transition-all"
              style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl btn-crystal flex items-center justify-center text-xs font-bold shrink-0">
                  {user.displayName.slice(0, 1)}
                </div>
                <div className="text-left min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold truncate">{user.displayName}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                      style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                    >
                      {user.role === 'admin'
                        ? t('workspace:sidebar.roleAdmin')
                        : t('workspace:sidebar.roleMember')}
                    </span>
                  </div>
                  <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:sidebar.accountHint')}
                  </div>
                </div>
              </div>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: 'var(--text-muted)' }}>
                <circle cx="12" cy="12" r="1" />
                <circle cx="12" cy="5" r="1" />
                <circle cx="12" cy="19" r="1" />
              </svg>
            </button>

            {userMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute bottom-full left-3 right-3 mb-1.5 crystal-popover rounded-2xl p-2 z-50 space-y-1 animate-crystal"
              >
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onOpenSettings();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer text-left hover:bg-black/5"
                  style={{ color: 'var(--brand)' }}
                >
                  <span>⚙️</span> {t('workspace:sidebar.settings')}
                </button>
                <div className="my-1" style={{ borderTop: '1px solid var(--border-soft)' }} />
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium cursor-pointer text-left text-rose-500"
                >
                  <span>↪</span> {t('workspace:sidebar.logout')}
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* ==================== Middle Column: Pages / Pinned / Trash ==================== */}
      {!focusMode && (
        <aside className="crystal-panel specular-track w-[272px] shrink-0 rounded-3xl flex flex-col h-full">
          {listMode === 'section' ? (
            <>
              <div className="p-3.5 pb-2.5 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {notebookColCollapsed && (
                    <button
                      type="button"
                      onClick={toggleNotebookColumn}
                      className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer transition-colors hover:bg-black/5"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--brand)',
                      }}
                      title={t('workspace:sidebar.expandNotebooks')}
                      aria-label={t('workspace:sidebar.expandNotebooks')}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="m13 17 5-5-5-5" />
                        <path d="m6 17 5-5-5-5" />
                      </svg>
                    </button>
                  )}
                  {activeSection && (
                    <span
                      className="w-3 h-3 rounded-full shrink-0 gem-facet"
                      style={{ ['--gem-color' as string]: activeSection.color }}
                    />
                  )}
                  <h2 className="text-sm font-bold truncate">
                    {activeSection?.name || t('workspace:section.unselected')}
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={!activeSection}
                  onClick={handleAddPage}
                  className="btn-crystal px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
                >
                  {t('workspace:page.addButton')}
                </button>
              </div>

              <div className="px-3 pb-3 shrink-0">
                <input
                  type="text"
                  value={pageFilter}
                  onChange={(e) => setPageFilter(e.target.value)}
                  placeholder={t('workspace:page.filterPlaceholder')}
                  className="w-full px-3 py-2 text-xs rounded-xl outline-none"
                  style={{
                    background: 'var(--glass-input)',
                    border: '1px solid var(--border-soft)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div
                className="flex-1 overflow-y-auto px-2.5 space-y-1.5 pb-6"
                onDragOver={handlePageListDragOver}
                onDragLeave={handlePageListDragLeave}
                onDrop={handlePageListDrop}
              >
                {visiblePages.length === 0 ? (
                  <div className="text-center py-10 px-4 space-y-2">
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {isFilteringPages
                        ? t('workspace:page.emptyFilter')
                        : t('workspace:page.emptySection')}
                    </div>
                    {activeSection && !isFilteringPages && (
                      <button
                        type="button"
                        onClick={handleAddPage}
                        className="px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                        style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                      >
                        {t('workspace:page.addButton')}
                      </button>
                    )}
                  </div>
                ) : (
                  visiblePages.map((p) => {
                    const isActive = activePage?.id === p.id;
                    const menuOpen = openPageMenuId === p.id;
                    const canDrag = !isFilteringPages;
                    const isDragging = dragPageId === p.id;
                    const dropIndicator =
                      dragOverPage?.id === p.id
                        ? getPageDropIndicator(dragOverPage.plan, dragOverPage.zone, p.id)
                        : null;
                    const isDropInside = dropIndicator?.kind === 'inside';
                    const childCount = childCountByParent.get(p.id) ?? 0;
                    const isNested = isNestedPage(p, pageNesting.pageIds);
                    const isExpanded = expandedParentIds.has(p.id);
                    const canMoveUp = !isFilteringPages && computeReorderedPageIdsForStep(pages, p.id, -1) !== null;
                    const canMoveDown = !isFilteringPages && computeReorderedPageIdsForStep(pages, p.id, 1) !== null;
                    return (
                      <div
                        key={p.id}
                        data-page-row
                        draggable={canDrag}
                        onDragStart={(e) => handlePageDragStart(e, p.id)}
                        onDragOver={(e) => handlePageDragOver(e, p.id)}
                        onDrop={(e) => {
                          // dragover does not fire on every pointer move: take the zone from where
                          // the page was actually released
                          const rect = e.currentTarget.getBoundingClientRect();
                          void handlePageDrop(e, p.id, getPageDropZone(e.clientY - rect.top, rect.height));
                        }}
                        onDragEnd={() => {
                          setDragPageId(null);
                          setDragOverPage(null);
                        }}
                        className={`relative group rounded-2xl transition-all ${p.parentPageId ? 'pl-3' : ''} ${
                          canDrag ? 'cursor-grab active:cursor-grabbing' : ''
                        } ${isDragging ? 'opacity-40 scale-[0.98]' : ''}`}
                        style={{
                          background: isDropInside
                            ? 'var(--brand-soft)'
                            : isActive
                              ? 'var(--glass-active)'
                              : 'transparent',
                          border: `1px solid ${
                            isDropInside ? 'var(--brand)' : isActive ? 'var(--rim-outer)' : 'transparent'
                          }`,
                          boxShadow: isActive ? 'var(--shadow-pill)' : 'none',
                        }}
                      >
                        {isDropInside && (
                          <div
                            className="pointer-events-none absolute right-2 -top-2.5 z-10 px-2 py-0.5 rounded-full text-[10px] font-bold"
                            style={{ background: 'var(--brand)', color: '#fff' }}
                          >
                            {t('workspace:page.dropAsSubpage')}
                          </div>
                        )}
                        {dropIndicator?.kind === 'line' && (
                          <div
                            className={`pointer-events-none absolute right-2 h-[2px] rounded-full ${
                              dropIndicator.indented ? 'left-7' : 'left-2'
                            } ${dropIndicator.edge === 'top' ? '-top-[2px]' : '-bottom-[2px]'}`}
                            style={{ background: 'var(--brand)' }}
                          />
                        )}
                        <div className="flex items-start justify-between gap-1 p-3">
                          <button
                            type="button"
                            onClick={() => void workspace.loadPageDetail(p.id)}
                            className="flex-1 text-left min-w-0 cursor-pointer"
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <div
                                className="text-[13px] font-bold truncate"
                                style={{ color: isActive ? 'var(--brand)' : 'var(--text-primary)' }}
                              >
                                {p.parentPageId && <span className="opacity-45 mr-1">└</span>}
                                {p.title || t('workspace:page.untitled')}
                              </div>
                              {p.isPinned && (
                                <span className="text-amber-400 text-xs shrink-0">★</span>
                              )}
                            </div>
                            <div
                              className="text-[11px] mt-1 truncate"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {p.preview || t('workspace:page.emptyPreview')}
                            </div>
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {childCount > 0 && !isFilteringPages && (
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
                                className="h-6 px-1.5 rounded-lg flex items-center gap-0.5 text-[11px] font-mono-num font-semibold shrink-0 cursor-pointer transition-colors"
                                style={{
                                  background: isExpanded
                                    ? 'var(--brand-soft)'
                                    : 'var(--glass-subtle)',
                                  border: `1px solid ${isExpanded ? 'var(--rim-outer)' : 'var(--border-soft)'}`,
                                  color: isExpanded ? 'var(--brand)' : 'var(--text-secondary)',
                                }}
                              >
                                <svg
                                  width="11"
                                  height="11"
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
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenPageMenuId(menuOpen ? null : p.id);
                              }}
                              aria-label={t('workspace:page.actionsAria')}
                              className="opacity-0 group-hover:opacity-100 focus:opacity-100 w-6 h-6 rounded-lg flex items-center justify-center shrink-0 cursor-pointer hover:bg-black/5"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              ⋯
                            </button>
                          </div>
                        </div>

                        {menuOpen && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-2 top-10 crystal-popover rounded-2xl p-1.5 z-50 w-40 space-y-0.5 animate-crystal"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                setOpenPageMenuId(null);
                                void handleAddSubpage(e, p.id);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                            >
                              {t('workspace:page.addSubpageMenu')}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                setOpenPageMenuId(null);
                                if (!p.isPinned) burstSparkles(e, softGlow);
                                void workspace.togglePinPage(p.id, !p.isPinned);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                            >
                              {p.isPinned ? t('workspace:page.unpinMenu') : t('workspace:page.pinMenu')}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                setOpenPageMenuId(null);
                                void handleExportPageMarkdown(p.id, e);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                            >
                              {t('workspace:page.exportMdMenu')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenPageMenuId(null);
                                void openShareModal(p);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                            >
                              {t('workspace:page.shareMenu')}
                            </button>
                            {isNested ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPageMenuId(null);
                                  void handleMovePage(p.id, { parentPageId: null });
                                }}
                                className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                              >
                                {t('workspace:page.promoteMenu')}
                              </button>
                            ) : (
                              pageNesting.topLevelCount > 1 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPageMenuId(null);
                                    setMoveDialog({ page: p, initialSectionId: p.sectionId });
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                                >
                                  {t('workspace:page.makeSubpageMenu')}
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setOpenPageMenuId(null);
                                setMoveDialog({ page: p });
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                            >
                              {t('workspace:page.moveMenu')}
                            </button>
                            {canMoveUp && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPageMenuId(null);
                                  void movePageOrder(p.id, -1);
                                }}
                                className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                              >
                                {t('workspace:page.moveUpOne')}
                              </button>
                            )}
                            {canMoveDown && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenPageMenuId(null);
                                  void movePageOrder(p.id, 1);
                                }}
                                className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer hover:bg-black/5"
                              >
                                {t('workspace:page.moveDownOne')}
                              </button>
                            )}
                            <div className="my-0.5" style={{ borderTop: '1px solid var(--border-soft)' }} />
                            <button
                              type="button"
                              onClick={() => {
                                setOpenPageMenuId(null);
                                void workspace.softDeletePage(p.id);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium text-rose-500 cursor-pointer hover:bg-rose-500/10"
                            >
                              {t('workspace:page.moveToTrashMenu')}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                {dragPageId && visiblePages.length > 0 && (
                  // Extra room below the last row while dragging, so the end drop zone is always reachable
                  <div className="relative h-14" aria-hidden="true">
                    {dragOverPage?.id === PAGE_LIST_END && dragOverPage.plan && (
                      <div
                        className="pointer-events-none absolute left-2 right-2 top-0 h-[2px] rounded-full"
                        style={{ background: 'var(--brand)' }}
                      />
                    )}
                  </div>
                )}
              </div>
            </>
          ) : listMode === 'pinned' ? (
            <>
              <div className="p-3.5 pb-2.5 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {notebookColCollapsed && (
                    <button
                      type="button"
                      onClick={toggleNotebookColumn}
                      className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--brand)',
                      }}
                      title={t('workspace:sidebar.expandNotebooks')}
                      aria-label={t('workspace:sidebar.expandNotebooks')}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="m13 17 5-5-5-5" />
                        <path d="m6 17 5-5-5-5" />
                      </svg>
                    </button>
                  )}
                  <h2 className="text-sm font-bold flex items-center gap-1.5">
                    <span className="text-amber-400">★</span>{' '}
                    {t('workspace:sidebar.pinnedTitleCount', { count: pinnedPages.length })}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setListMode('section')}
                  className="text-xs font-semibold cursor-pointer"
                  style={{ color: 'var(--brand)' }}
                >
                  {t('workspace:section.backToSection')}
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-2.5 space-y-1.5 pb-6">
                {pinnedPages.length === 0 ? (
                  <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:sidebar.pinnedEmpty')}
                  </div>
                ) : (
                  pinnedPages.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setListMode('section');
                        void workspace.jumpToPage(p.notebookId, p.sectionId, p.id);
                      }}
                      className="w-full text-left p-3 rounded-2xl cursor-pointer transition-all"
                      style={{
                        background:
                          activePage?.id === p.id ? 'var(--glass-active)' : 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                      }}
                    >
                      <div className="text-[13px] font-bold truncate">
                        {p.title || t('workspace:page.untitled')}
                      </div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                        {p.notebookIcon} {p.notebookName} › {p.sectionName}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <div className="p-3.5 pb-2.5 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {notebookColCollapsed && (
                    <button
                      type="button"
                      onClick={toggleNotebookColumn}
                      className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--brand)',
                      }}
                      title={t('workspace:sidebar.expandNotebooks')}
                      aria-label={t('workspace:sidebar.expandNotebooks')}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="m13 17 5-5-5-5" />
                        <path d="m6 17 5-5-5-5" />
                      </svg>
                    </button>
                  )}
                  <h2 className="text-sm font-bold">
                    {t('workspace:sidebar.trashTitle', { count: trashPages.length })}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  {trashPages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void workspace.emptyTrash()}
                      className="text-[11px] font-semibold text-rose-500 cursor-pointer"
                    >
                      {t('workspace:sidebar.emptyTrash')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setListMode('section')}
                    className="text-xs font-semibold cursor-pointer"
                    style={{ color: 'var(--brand)' }}
                  >
                    {t('common:actions.back')}
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto px-2.5 space-y-2 pb-6">
                {trashPages.length === 0 ? (
                  <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:sidebar.trashEmpty')}
                  </div>
                ) : (
                  trashPages.map((p) => (
                    <div
                      key={p.id}
                      className="p-3 rounded-2xl space-y-2"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                      }}
                    >
                      <div>
                        <div className="text-xs font-bold truncate">
                          {p.title || t('workspace:page.untitled')}
                        </div>
                        <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {p.notebookIcon} {p.notebookName} › {p.sectionName}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void workspace.restorePage(p.id)}
                          className="flex-1 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                          style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                        >
                          {t('workspace:sidebar.restore')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void workspace.permanentDeletePage(p.id)}
                          className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-rose-500 cursor-pointer"
                          style={{ background: 'rgba(244, 63, 94, 0.10)' }}
                        >
                          {t('workspace:sidebar.deletePermanently')}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </aside>
      )}

      {/* ==================== Right Column: Editor Canvas ==================== */}
      <div className="crystal-canvas flex-1 rounded-3xl flex flex-col h-full overflow-hidden">
        {/* Top Breadcrumb & Actions Bar */}
        <div
          className="h-12 px-5 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <div className="flex items-center gap-2 text-xs min-w-0" style={{ color: 'var(--text-muted)' }}>
            <button
              type="button"
              onClick={() => setFocusMode((prev) => !prev)}
              className="p-1.5 rounded-xl cursor-pointer"
              style={{
                background: focusMode ? 'var(--brand-soft)' : 'var(--glass-subtle)',
                border: '1px solid var(--border-soft)',
                color: focusMode ? 'var(--brand)' : 'var(--text-secondary)',
              }}
              title={focusMode ? t('workspace:sidebar.focusExit') : t('workspace:sidebar.focusEnter')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <path d="M9 3v18" />
              </svg>
            </button>
            {activeNotebook && (
              <>
                <span className="truncate">{activeNotebook.name}</span>
                <span className="opacity-40">›</span>
              </>
            )}
            {activeSection && (
              <>
                <span className="truncate">{activeSection.name}</span>
                <span className="opacity-40">›</span>
              </>
            )}
            <span className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {activePage ? activePage.title || t('workspace:page.untitled') : t('workspace:page.unselected')}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activePage && (
              <>
                <span
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium"
                  style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                >
                  <span className={syncBadge.dot}>✦</span> {syncBadge.label}
                </span>
              <button
                type="button"
                onClick={(e) => {
                  if (!activePage.isPinned) burstSparkles(e, softGlow);
                  void workspace.togglePinPage(activePage.id, !activePage.isPinned);
                }}
                className="w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer"
                style={{
                  background: 'var(--glass-subtle)',
                  color: activePage.isPinned ? '#F59E0B' : 'var(--text-muted)',
                }}
                title={t('workspace:page.pinAction')}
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
                onClick={(e) => void handleCopyEditorContent(e)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer flex items-center gap-1"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:page.copyContentTitle')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                  <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                </svg>
                {t('common:actions.copy')}
              </button>
              <button
                type="button"
                onClick={(e) => void handleExportPageMarkdown(activePage.id, e)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer flex items-center gap-1"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:page.exportMdTitle')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" x2="12" y1="15" y2="3" />
                </svg>
                {t('workspace:page.exportMdButton')}
              </button>
              <button
                type="button"
                onClick={() => void openShareModal(activePage)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer flex items-center gap-1"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:page.shareTitle')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <line x1="8.59" x2="15.42" y1="13.51" y2="17.49" />
                  <line x1="15.41" x2="8.59" y1="6.51" y2="10.49" />
                </svg>
                {t('workspace:page.shareButton')}
              </button>
              <button
                type="button"
                onClick={(e) => void handleAddSubpage(e)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
              >
                {t('workspace:page.addSubpageButton')}
              </button>
              <button
                type="button"
                onClick={() => setMoveDialog({ page: activePage })}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
                title={t('workspace:page.moveTitle')}
              >
                ⇄
              </button>
              <button
                type="button"
                onClick={() => void workspace.softDeletePage(activePage.id)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-medium text-rose-500 cursor-pointer"
                style={{ background: 'rgba(244, 63, 94, 0.08)' }}
                title={t('workspace:page.moveToTrash')}
              >
                🗑
              </button>
              </>
            )}
            <NotificationBell variant="desktop" />
          </div>
        </div>

        {/* Editor Area */}
        {activePage ? (
          <div className="flex-1 overflow-y-auto px-8 sm:px-14 py-6">
            <div className="max-w-[740px] mx-auto animate-crystal flex flex-col min-h-full">
              <input
                ref={titleInputRef}
                type="text"
                maxLength={200}
                disabled={interactionLocked}
                value={activePage.title}
                onFocus={() => setEditorActive('desktop-title', true)}
                onBlur={() => setEditorActive('desktop-title', false)}
                onChange={(e) => workspace.updateActivePageDraft({ title: e.target.value })}
                placeholder={t('workspace:page.untitled')}
                className="w-full text-[28px] font-extrabold tracking-tight bg-transparent outline-none mb-3"
                style={{ color: 'var(--text-primary)' }}
              />

              <div
                className="flex flex-wrap items-center gap-2 pb-4 mb-4 text-xs"
                style={{ borderBottom: '1px solid var(--border-soft)', color: 'var(--text-muted)' }}
              >
                <span className="font-mono-num">
                  {t('workspace:page.updatedAt', { time: formatRelativeTime(activePage.updatedAt) })}
                </span>
                <span>·</span>
                {activeSection && (
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                    style={{
                      background: `${activeSection.color}1A`,
                      color: activeSection.color,
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full gem-facet"
                      style={{ ['--gem-color' as string]: activeSection.color }}
                    />
                    {activeSection.name}
                  </span>
                )}
                {isActivePagePubliclyShared ? (
                  <button
                    type="button"
                    onClick={() => void openShareModal(activePage)}
                    className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {t('workspace:page.sharedBadge')}
                  </button>
                ) : activePageShareStatus === 'loaded' ? (
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[11px]"
                    style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {t('workspace:page.privateBadge')}
                  </span>
                ) : activePageShareStatus === 'loading' ? (
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[11px]"
                    style={{ background: 'var(--glass-subtle)', color: 'var(--text-muted)' }}
                  >
                    {t('workspace:page.visibilityChecking')}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void workspace.refreshActivePageShare(activePage.id)}
                    className="px-2.5 py-0.5 rounded-full text-[11px] cursor-pointer"
                    style={{ background: 'rgba(245, 158, 11, 0.12)', color: 'var(--text-secondary)' }}
                  >
                    {t('workspace:page.visibilityUnknown')}
                  </button>
                )}
              </div>

              <NoteEditor
                key={activePage.id}
                pageId={activePage.id}
                contentJson={activePage.contentJson}
                contentText={activePage.contentText}
                remoteRevision={remoteRevision}
                attachmentRevision={attachmentRevision}
                variant="desktop"
                softGlow={softGlow}
                editable={!interactionLocked}
                attachmentLabelMode={attachmentLabelMode}
                onChange={(payload) => workspace.updateActivePageDraft(payload)}
                onFocusChange={(focused) => setEditorActive('desktop-editor', focused)}
                onBlurSave={() => void workspace.flushPendingSave()}
                onToast={onToast}
              />
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
            <BrandLogo size="lg" />
            <div className="space-y-1.5 max-w-sm">
              <h3 className="text-lg font-extrabold">
                {!activeNotebook
                  ? t('workspace:empty.welcomeTitle')
                  : !activeSection
                    ? t('workspace:empty.noSectionTitle', { name: activeNotebook.name })
                    : t('workspace:empty.noPageTitle', { name: activeSection.name })}
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {!activeNotebook
                  ? t('workspace:empty.welcomeDesc')
                  : !activeSection
                    ? t('workspace:empty.noSectionDesc')
                    : t('workspace:empty.noPageDesc')}
              </p>
            </div>
            {!activeNotebook ? (
              <button
                type="button"
                onClick={() => setNbDialog({ mode: 'create' })}
                className="btn-crystal px-6 py-2.5 rounded-2xl text-sm font-bold cursor-pointer"
              >
                {t('workspace:notebook.addButton')}
              </button>
            ) : !activeSection ? (
              <button
                type="button"
                onClick={() => setSecDialog({ mode: 'create' })}
                className="btn-crystal px-6 py-2.5 rounded-2xl text-sm font-bold cursor-pointer"
              >
                {t('workspace:section.addButton')}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleAddPage}
                className="btn-crystal px-6 py-2.5 rounded-2xl text-sm font-bold cursor-pointer"
              >
                {t('workspace:page.addButton')}
              </button>
            )}
          </div>
        )}
      </div>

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
            moveDialog.page.sectionId === activeSection?.id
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
    </main>
  );
}
