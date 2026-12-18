import { useCallback, useEffect, useRef, useState } from 'react';
import {
  GEM_COLORS,
  type NotebookItem,
  type PageDetail,
  type PageShareInfo,
  type PageSummary,
  type RealtimeTransport,
  type SectionItem,
  type WorkspaceEvent,
} from '@shared/types';
import { groupPageOrder } from '@shared/page-order';
import { SendCancelledError, createOrderedSendQueue } from '@client/utils/orderedSendQueue';
import { ApiError, eventsApi, getClientId, notesApi, sharesApi } from '@client/api/client';
import i18n from '@client/i18n';
import { getErrorMessage } from '@client/i18n/errors';
import { formatRelativeTime } from '@client/i18n/format';
import { pushAppNotification } from '@client/stores/notifications';
import {
  type FlushSaveOutcome,
  createDraftDrainController,
} from '@client/utils/asyncGuards';

export { formatRelativeTime };

export type SyncStatus = 'synced' | 'dirty' | 'saving' | 'error';

export interface RemoteConflictState {
  kind: 'updated' | 'deleted';
  pageId: string;
  hasLocalChanges: boolean;
  serverPage: PageDetail | null;
  permanent?: boolean;
  detectedAt: number;
}

export interface PageMoveRequest {
  sectionId?: string;
  parentPageId: string | null;
  beforeId?: string;
  afterId?: string;
}

/** Copies a page's tree position (section, parent, order) from a fresher summary */
function withPagePlacement(prev: PageDetail, next: PageSummary): PageDetail {
  return {
    ...prev,
    sectionId: next.sectionId,
    notebookId: next.notebookId,
    parentPageId: next.parentPageId,
    sortOrder: next.sortOrder,
    sectionName: next.sectionName ?? prev.sectionName,
    sectionColor: next.sectionColor ?? prev.sectionColor,
    notebookName: next.notebookName ?? prev.notebookName,
    notebookIcon: next.notebookIcon ?? prev.notebookIcon,
  };
}

function buildContentJsonFromText(text: string): string {
  if (!text) return '{"type":"doc","content":[]}';
  const paragraphs = text.split('\n').map((line) =>
    line
      ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
      : { type: 'paragraph' },
  );
  return JSON.stringify({ type: 'doc', content: paragraphs });
}

interface PendingDraft {
  pageId: string;
  title: string;
  contentJson: string;
  contentText: string;
}

const WS_HEARTBEAT_MS = 25_000;
const WS_POLL_FALLBACK_MS = 30_000;
const WS_MAX_FAILURES_BEFORE_POLLING = 4;

export function useWorkspace(
  sessionUserId: string | null,
  onToast: (msg: string) => void,
  realtimeTransport: RealtimeTransport = 'sse',
  options?: {
    interactionLocked?: boolean;
    onSessionExpired?: () => void;
    onServerReconnected?: () => void;
  },
) {
  const enabled = Boolean(sessionUserId);
  const [loading, setLoading] = useState(true);
  const [notebooks, setNotebooks] = useState<NotebookItem[]>([]);
  const [allSections, setAllSections] = useState<SectionItem[]>([]);
  const [sections, setSections] = useState<SectionItem[]>([]);
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [pinnedPages, setPinnedPages] = useState<PageSummary[]>([]);
  const [trashPages, setTrashPages] = useState<PageSummary[]>([]);

  const [activeNotebookId, setActiveNotebookId] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<PageDetail | null>(null);
  const [activePageShareState, setActivePageShareState] = useState<{
    pageId: string | null;
    status: 'loading' | 'loaded' | 'unknown';
    share: PageShareInfo | null;
  }>({ pageId: null, status: 'loaded', share: null });
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('synced');
  const [remoteRevision, setRemoteRevision] = useState(0);
  const [attachmentRevision, setAttachmentRevision] = useState(0);
  const [shareChangeEvent, setShareChangeEvent] = useState<{ pageId: string | null; seq: number }>({
    pageId: null,
    seq: 0,
  });
  const [shareProbeSeq, setShareProbeSeq] = useState(0);
  const [remoteConflict, setRemoteConflict] = useState<RemoteConflictState | null>(null);
  const activePageShareSeqRef = useRef(0);

  const drainRef = useRef(createDraftDrainController<PendingDraft>());
  const saveTimerRef = useRef<number | null>(null);
  const pageLoadSeqRef = useRef(0);
  const sectionLoadSeqRef = useRef(0);
  const notebookLoadSeqRef = useRef(0);
  const draftVersionRef = useRef(0);
  const baseUpdatedAtRef = useRef<{ pageId: string; updatedAt: number } | null>(null);
  const pageBaseUpdatedAtRef = useRef<Map<string, number>>(new Map());
  const activeEditSourcesRef = useRef<Set<string>>(new Set());
  const sidebarRefreshTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const sessionUserIdRef = useRef(sessionUserId);
  sessionUserIdRef.current = sessionUserId;
  const interactionLockedPropRef = useRef(Boolean(options?.interactionLocked));
  interactionLockedPropRef.current = Boolean(options?.interactionLocked);
  const manualInteractionLockRef = useRef(false);
  const isInteractionLocked = () =>
    interactionLockedPropRef.current || manualInteractionLockRef.current;
  const setInteractionLocked = useCallback((locked: boolean) => {
    manualInteractionLockRef.current = locked;
  }, []);
  const onSessionExpiredRef = useRef(options?.onSessionExpired);
  onSessionExpiredRef.current = options?.onSessionExpired;
  const onServerReconnectedRef = useRef(options?.onServerReconnected);
  onServerReconnectedRef.current = options?.onServerReconnected;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      drainRef.current.invalidateSession();
    };
  }, []);

  const isSessionAlive = useCallback(
    (reqEpoch: number) => mountedRef.current && drainRef.current.getSessionEpoch() === reqEpoch,
    [],
  );

  const displayedPageId = activePage?.id ?? null;

  const refreshActivePageShare = useCallback(
    async (targetPageId?: string | null) => {
      const pageId = targetPageId ?? activePageRef.current?.id ?? null;
      if (!pageId) {
        activePageShareSeqRef.current += 1;
        setActivePageShareState({ pageId: null, status: 'loaded', share: null });
        return;
      }
      const reqSeq = ++activePageShareSeqRef.current;
      const reqEpoch = drainRef.current.getSessionEpoch();
      setActivePageShareState((prev) => ({
        pageId,
        status: 'loading',
        share: prev.pageId === pageId ? prev.share : null,
      }));
      try {
        const res = await sharesApi.get(pageId);
        if (!isSessionAlive(reqEpoch) || activePageShareSeqRef.current !== reqSeq) return;
        if (activePageRef.current?.id === pageId) {
          setActivePageShareState({ pageId, status: 'loaded', share: res.share });
        }
      } catch {
        if (!isSessionAlive(reqEpoch) || activePageShareSeqRef.current !== reqSeq) return;
        if (activePageRef.current?.id === pageId) {
          setActivePageShareState({ pageId, status: 'unknown', share: null });
        }
      }
    },
    [isSessionAlive],
  );

  const commitActivePageShare = useCallback((pageId: string, share: PageShareInfo | null) => {
    // 仅当变更对应当前正在展示的页面时更新与取消活跃请求，避免侧边栏操作其他页面打断当前页查询
    if (activePageRef.current?.id !== pageId) return;
    activePageShareSeqRef.current += 1;
    setActivePageShareState({ pageId, status: 'loaded', share });
  }, []);

  const markActivePageShareUnknown = useCallback((pageId: string) => {
    if (activePageRef.current?.id !== pageId) return;
    activePageShareSeqRef.current += 1;
    setActivePageShareState({ pageId, status: 'unknown', share: null });
  }, []);

  useEffect(() => {
    if (!enabled) {
      activePageShareSeqRef.current += 1;
      setActivePageShareState({ pageId: null, status: 'loaded', share: null });
      return;
    }
    void refreshActivePageShare(displayedPageId);
  }, [displayedPageId, enabled, refreshActivePageShare]);

  const activeNotebookIdRef = useRef(activeNotebookId);
  activeNotebookIdRef.current = activeNotebookId;
  const activeSectionIdRef = useRef(activeSectionId);
  activeSectionIdRef.current = activeSectionId;
  const activePageIdRef = useRef(activePageId);
  activePageIdRef.current = activePageId;
  const activePageRef = useRef(activePage);
  // Bumped by every move/reorder of the page list, and by any other action that writes a fresh
  // list from the server, so a slow move/reorder response cannot overwrite a newer list
  const pageListMutationSeqRef = useRef(0);
  // Moves/reorders still in flight, and whether any of their responses was skipped as stale
  const pageListPendingRef = useRef(0);
  const pageListSkippedRef = useRef(false);
  // Bumped each time a move/reorder settles: with the counter above, a list read can tell
  // whether one started or finished while it was in flight
  const pageListSettledSeqRef = useRef(0);
  // Moves/reorders reach the server in the order the user made them (see reservePageListTurn)
  const pageListSendQueueRef = useRef<ReturnType<typeof createOrderedSendQueue> | null>(null);
  // Latest remote placement lookup of the open page; an older one that answers late is dropped
  const placementSeqRef = useRef(0);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  activePageRef.current = activePage;
  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;
  const remoteConflictRef = useRef(remoteConflict);
  remoteConflictRef.current = remoteConflict;

  const isEditorActive = () => activeEditSourcesRef.current.size > 0;

  const setEditorActive = useCallback((source: string, active: boolean) => {
    if (active) {
      activeEditSourcesRef.current.add(source);
    } else {
      activeEditSourcesRef.current.delete(source);
    }
  }, []);

  const reportError = useCallback(
    (err: unknown, fallbackKey: string) => {
      const fallbackText = String(i18n.t(fallbackKey as never));
      const detail = getErrorMessage(err, fallbackKey);
      onToast(detail);
      pushAppNotification({
        titleKey: fallbackKey,
        body: detail !== fallbackText ? detail : undefined,
        category: 'sync',
        severity: 'critical',
        dedupeKey: `sync:err:${fallbackKey}`,
        expectedUserId: sessionUserIdRef.current ?? undefined,
      });
    },
    [onToast],
  );

  const flushPendingSave = useCallback(
    async (options?: { force?: boolean; silentAuthExpired?: boolean }): Promise<FlushSaveOutcome> => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      const outcome = await drainRef.current.flush(
        async (draft, { force, epoch }) => {
          setSyncStatus('saving');
          const expectedUpdatedAt = !force
            ? (pageBaseUpdatedAtRef.current.get(draft.pageId) ??
                (baseUpdatedAtRef.current?.pageId === draft.pageId
                  ? baseUpdatedAtRef.current.updatedAt
                  : undefined))
            : undefined;

          try {
            const { page } = await notesApi.updatePage(draft.pageId, {
              title: draft.title,
              contentText: draft.contentText,
              contentJson: draft.contentJson,
              ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
            });
            if (!isSessionAlive(epoch)) {
              return 'error';
            }
            pageBaseUpdatedAtRef.current.set(page.id, page.updatedAt);
            if (baseUpdatedAtRef.current?.pageId === page.id || activePageIdRef.current === page.id) {
              baseUpdatedAtRef.current = { pageId: page.id, updatedAt: page.updatedAt };
            }
            setPages((prev) =>
              prev.map((p) =>
                p.id === page.id
                  ? { ...p, title: page.title, preview: page.preview, updatedAt: page.updatedAt }
                  : p,
              ),
            );
            setPinnedPages((prev) =>
              prev.map((p) =>
                p.id === page.id
                  ? { ...p, title: page.title, preview: page.preview, updatedAt: page.updatedAt }
                  : p,
              ),
            );
            setActivePage((prev) =>
              prev && prev.id === page.id ? { ...prev, updatedAt: page.updatedAt } : prev,
            );
            return 'saved';
          } catch (err) {
            if (!isSessionAlive(epoch)) {
              return 'error';
            }
            if (err instanceof ApiError && err.status === 401) {
              setSyncStatus('error');
              if (!options?.silentAuthExpired) {
                const expiredMsg = i18n.t('workspace:sync.sessionExpiredKeepDraft');
                onToast(expiredMsg);
                pushAppNotification({
                  titleKey: 'workspace:sync.saveFailedTitle',
                  bodyKey: 'workspace:sync.sessionExpiredKeepDraft',
                  category: 'sync',
                  severity: 'critical',
                  dedupeKey: 'sync:auth_expired',
                  persist: false,
                  expectedUserId: sessionUserIdRef.current ?? undefined,
                });
              }
              return 'auth_expired';
            }
            if (err instanceof ApiError && err.status === 409 && err.code === 'PAGE_CONFLICT') {
              const serverPage =
                (err.details as { serverPage?: PageDetail } | undefined)?.serverPage ?? null;
              setSyncStatus('dirty');
              setRemoteConflict({
                kind: 'updated',
                pageId: draft.pageId,
                hasLocalChanges: true,
                serverPage,
                detectedAt: Date.now(),
              });
              pushAppNotification({
                titleKey: 'notifications:items.syncConflictTitle',
                bodyKey: 'workspace:sync.conflictBody',
                bodyParams: { title: draft.title || i18n.t('workspace:page.untitled') },
                category: 'sync',
                severity: 'critical',
                dedupeKey: `sync:conflict:${draft.pageId}`,
                persist: false,
                expectedUserId: sessionUserIdRef.current ?? undefined,
              });
              return 'conflict';
            }
            setSyncStatus('error');
            const reason = getErrorMessage(err, 'workspace:sync.serviceUnavailable');
            pushAppNotification({
              titleKey: 'workspace:sync.saveFailedTitle',
              bodyKey: 'workspace:sync.saveFailedBody',
              bodyParams: {
                title: draft.title || i18n.t('workspace:page.untitled'),
                reason,
              },
              category: 'sync',
              severity: 'critical',
              dedupeKey: `sync:save:${draft.pageId}`,
              persist: false,
              expectedUserId: sessionUserIdRef.current ?? undefined,
            });
            return 'error';
          }
        },
        { force: options?.force },
      );

      if (outcome === 'saved' && !drainRef.current.hasPending()) {
        setSyncStatus('synced');
      }

      return outcome;
    },
    [isSessionAlive, onToast],
  );

  const ensureSavedBeforeAction = useCallback(async (): Promise<boolean> => {
    const result = await flushPendingSave();
    if (result === 'saved') return true;
    if (result !== 'auth_expired') {
      onToast(i18n.t('workspace:toast.saveFailedStayOnPage'));
    }
    return false;
  }, [flushPendingSave, onToast]);

  const refreshGlobalMeta = useCallback(async () => {
    const reqEpoch = drainRef.current.getSessionEpoch();
    const [nbRes, allSecRes, pinRes, trashRes] = await Promise.all([
      notesApi.listNotebooks(),
      notesApi.listAllSections(),
      notesApi.listPinnedPages(),
      notesApi.listTrashPages(),
    ]);
    if (!isSessionAlive(reqEpoch)) {
      return { notebooks: [], allSections: [], pinnedPages: [], trashPages: [] };
    }
    setNotebooks(nbRes.notebooks);
    setAllSections(allSecRes.sections);
    setPinnedPages(pinRes.pages);
    setTrashPages(trashRes.pages);
    return {
      notebooks: nbRes.notebooks,
      allSections: allSecRes.sections,
      pinnedPages: pinRes.pages,
      trashPages: trashRes.pages,
    };
  }, [isSessionAlive]);

  const loadPageDetail = useCallback(
    async (pageId: string | null, options?: { force?: boolean }) => {
      if (
        !options?.force &&
        pageId !== null &&
        activePageRef.current?.id === pageId
      ) {
        return activePageRef.current;
      }
      const reqEpoch = drainRef.current.getSessionEpoch();
      if (!(await ensureSavedBeforeAction())) return null;
      if (!isSessionAlive(reqEpoch)) return null;
      const loadSeq = ++pageLoadSeqRef.current;
      const startDraftVersion = draftVersionRef.current;
      setRemoteConflict(null);
      setActivePageId(pageId);
      if (!pageId) {
        baseUpdatedAtRef.current = null;
        setActivePage(null);
        setSyncStatus('synced');
        return null;
      }
      try {
        const { page } = await notesApi.getPage(pageId);
        if (!isSessionAlive(reqEpoch) || pageLoadSeqRef.current !== loadSeq) {
          return null;
        }
        // Guard against a same-page reload response arriving after newer local edits
        if (
          activePageRef.current?.id === page.id &&
          draftVersionRef.current !== startDraftVersion
        ) {
          return activePageRef.current;
        }
        // If the user typed into the previous page while this page was loading, flush it before swapping
        if (drainRef.current.hasPendingForOtherPage(page.id)) {
          const preSwapOk = await ensureSavedBeforeAction();
          if (!preSwapOk || !isSessionAlive(reqEpoch) || pageLoadSeqRef.current !== loadSeq) {
            setActivePageId(activePageRef.current?.id ?? null);
            return null;
          }
        }
        pageBaseUpdatedAtRef.current.set(page.id, page.updatedAt);
        baseUpdatedAtRef.current = { pageId: page.id, updatedAt: page.updatedAt };
        setActivePage(page);
        if (!drainRef.current.hasPending()) {
          setSyncStatus('synced');
        }
        return page;
      } catch (err) {
        if (!isSessionAlive(reqEpoch) || pageLoadSeqRef.current !== loadSeq) {
          return null;
        }
        reportError(err, 'workspace:errors.loadPage');
        return null;
      }
    },
    [ensureSavedBeforeAction, isSessionAlive, reportError],
  );

  const loadSectionPages = useCallback(
    async (sectionId: string | null, preferredPageId?: string | null) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      if (!(await ensureSavedBeforeAction())) return [];
      if (!isSessionAlive(reqEpoch)) return [];
      const secSeq = ++sectionLoadSeqRef.current;
      setActiveSectionId(sectionId);
      if (!sectionId) {
        setPages([]);
        setActivePageId(null);
        setActivePage(null);
        return [];
      }
      const { pages: nextPages } = await notesApi.listPages(sectionId);
      if (!isSessionAlive(reqEpoch) || sectionLoadSeqRef.current !== secSeq) {
        return [];
      }
      setPages(nextPages);
      const targetId =
        preferredPageId !== undefined
          ? preferredPageId
          : (nextPages[0]?.id ?? null);
      if (targetId && nextPages.some((p) => p.id === targetId)) {
        await loadPageDetail(targetId);
      } else {
        if (drainRef.current.hasPending()) {
          const preSwapOk = await ensureSavedBeforeAction();
          if (!preSwapOk || !isSessionAlive(reqEpoch) || sectionLoadSeqRef.current !== secSeq) {
            return nextPages;
          }
        }
        setActivePageId(null);
        setActivePage(null);
      }
      return nextPages;
    },
    [ensureSavedBeforeAction, isSessionAlive, loadPageDetail],
  );

  const selectNotebook = useCallback(
    async (notebookId: string | null, preferredSectionId?: string | null, preferredPageId?: string | null) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      if (!(await ensureSavedBeforeAction())) return;
      if (!isSessionAlive(reqEpoch)) return;
      const nbSeq = ++notebookLoadSeqRef.current;
      setActiveNotebookId(notebookId);
      if (!notebookId) {
        setSections([]);
        setPages([]);
        setActiveSectionId(null);
        setActivePageId(null);
        setActivePage(null);
        return;
      }
      const { sections: nextSecs } = await notesApi.listSections(notebookId);
      if (!isSessionAlive(reqEpoch) || notebookLoadSeqRef.current !== nbSeq) {
        return;
      }
      setSections(nextSecs);
      const targetSecId =
        preferredSectionId && nextSecs.some((s) => s.id === preferredSectionId)
          ? preferredSectionId
          : (nextSecs[0]?.id ?? null);
      await loadSectionPages(targetSecId, preferredPageId);
    },
    [ensureSavedBeforeAction, isSessionAlive, loadSectionPages],
  );

  // Initial load on authentication, and immediate reset on logout or account switch
  useEffect(() => {
    drainRef.current.invalidateSession();
    pageLoadSeqRef.current += 1;
    sectionLoadSeqRef.current += 1;
    notebookLoadSeqRef.current += 1;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (sidebarRefreshTimerRef.current !== null) {
      window.clearTimeout(sidebarRefreshTimerRef.current);
      sidebarRefreshTimerRef.current = null;
    }
    baseUpdatedAtRef.current = null;
    pageBaseUpdatedAtRef.current.clear();
    activeEditSourcesRef.current.clear();

    setNotebooks([]);
    setAllSections([]);
    setSections([]);
    setPages([]);
    setPinnedPages([]);
    setTrashPages([]);
    setActiveNotebookId(null);
    setActiveSectionId(null);
    setActivePageId(null);
    setActivePage(null);
    setRemoteConflict(null);
    setSyncStatus('synced');

    if (!sessionUserId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    refreshGlobalMeta()
      .then(async ({ notebooks: nbs }) => {
        if (cancelled) return;
        if (nbs.length > 0) {
          await selectNotebook(nbs[0].id);
        } else {
          setSections([]);
          setPages([]);
          setActiveNotebookId(null);
          setActiveSectionId(null);
          setActivePageId(null);
          setActivePage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) reportError(err, 'workspace:errors.loadWorkspace');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      drainRef.current.invalidateSession();
    };
  }, [sessionUserId, refreshGlobalMeta, selectNotebook, reportError]);

  // Flush pending draft on unload
  useEffect(() => {
    const onBeforeUnload = () => {
      if (drainRef.current.hasPending()) {
        void flushPendingSave();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [flushPendingSave]);

  const updateActivePageDraft = useCallback(
    (patch: { title?: string; contentJson?: string; contentText?: string }) => {
      if (isInteractionLocked()) return;
      draftVersionRef.current += 1;
      setActivePage((prev) => {
        if (!prev) return prev;
        const nextTitle = patch.title ?? prev.title;
        const nextText = patch.contentText ?? prev.contentText;
        const nextJson =
          patch.contentJson ??
          (patch.contentText !== undefined
            ? buildContentJsonFromText(patch.contentText)
            : prev.contentJson);
        const preview = nextText.replace(/\s+/g, ' ').trim().slice(0, 120);

        drainRef.current.enqueue({
          pageId: prev.id,
          title: nextTitle,
          contentJson: nextJson,
          contentText: nextText,
        });
        setSyncStatus('dirty');

        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
        }
        saveTimerRef.current = window.setTimeout(() => {
          void flushPendingSave();
        }, 520);

        setPages((list) =>
          list.map((p) => (p.id === prev.id ? { ...p, title: nextTitle, preview } : p)),
        );
        setPinnedPages((list) =>
          list.map((p) => (p.id === prev.id ? { ...p, title: nextTitle, preview } : p)),
        );

        return {
          ...prev,
          title: nextTitle,
          contentJson: nextJson,
          contentText: nextText,
          preview,
        };
      });
    },
    [flushPendingSave],
  );

  // ==================== CRUD Actions ====================

  const createNotebook = useCallback(
    async (input?: { name?: string; icon?: string; color?: string }) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const defaultName =
          input?.name?.trim() ||
          i18n.t('workspace:notebook.newDefaultName', { index: notebooks.length + 1 });
        const color = input?.color || GEM_COLORS[notebooks.length % GEM_COLORS.length];
        const icon = input?.icon || '📓';
        const res = await notesApi.createNotebook({
          name: defaultName,
          icon,
          color,
          createDefaultSection: true,
          defaultSectionName: i18n.t('workspace:section.defaultName'),
        });
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        await selectNotebook(res.notebook.id, res.defaultSection?.id ?? null, null);
        if (!isSessionAlive(reqEpoch)) return null;
        onToast(i18n.t('workspace:toast.notebookCreated', { name: res.notebook.name }));
        return res;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.createNotebook');
        return null;
      }
    },
    [notebooks.length, isSessionAlive, refreshGlobalMeta, selectNotebook, onToast, reportError],
  );

  const updateNotebook = useCallback(
    async (id: string, patch: { name?: string; icon?: string; color?: string }) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const { notebook } = await notesApi.updateNotebook(id, patch);
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        onToast(i18n.t('workspace:toast.notebookUpdated', { name: notebook.name }));
        return notebook;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.updateNotebook');
        return null;
      }
    },
    [isSessionAlive, refreshGlobalMeta, onToast, reportError],
  );

  const deleteNotebook = useCallback(
    async (id: string) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        if (!(await ensureSavedBeforeAction())) return false;
        if (!isSessionAlive(reqEpoch)) return false;
        await notesApi.deleteNotebook(id);
        if (!isSessionAlive(reqEpoch)) return false;
        const { notebooks: nextNbs } = await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return false;
        if (activeNotebookId === id) {
          await selectNotebook(nextNbs[0]?.id ?? null);
        }
        if (isSessionAlive(reqEpoch)) {
          onToast(i18n.t('workspace:toast.notebookDeleted'));
        }
        return true;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.deleteNotebook');
        return false;
      }
    },
    [activeNotebookId, ensureSavedBeforeAction, isSessionAlive, refreshGlobalMeta, selectNotebook, onToast, reportError],
  );

  const createSection = useCallback(
    async (notebookId: string, input?: { name?: string; color?: string }) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const nbSections = allSections.filter((s) => s.notebookId === notebookId);
        const name =
          input?.name?.trim() ||
          i18n.t('workspace:section.newDefaultName', { index: nbSections.length + 1 });
        const color = input?.color || GEM_COLORS[nbSections.length % GEM_COLORS.length];
        const { section } = await notesApi.createSection(notebookId, { name, color });
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        if (activeNotebookId === notebookId) {
          const { sections: nextSecs } = await notesApi.listSections(notebookId);
          if (!isSessionAlive(reqEpoch)) return null;
          setSections(nextSecs);
          await loadSectionPages(section.id, null);
        }
        if (isSessionAlive(reqEpoch)) {
          onToast(i18n.t('workspace:toast.sectionCreated', { name: section.name }));
        }
        return section;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.createSection');
        return null;
      }
    },
    [allSections, activeNotebookId, isSessionAlive, refreshGlobalMeta, loadSectionPages, onToast, reportError],
  );

  const updateSection = useCallback(
    async (id: string, patch: { name?: string; color?: string }) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const { section } = await notesApi.updateSection(id, patch);
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        if (activeNotebookId) {
          const { sections: nextSecs } = await notesApi.listSections(activeNotebookId);
          if (!isSessionAlive(reqEpoch)) return null;
          setSections(nextSecs);
        }
        setActivePage((prev) =>
          prev && prev.sectionId === id
            ? { ...prev, sectionName: section.name, sectionColor: section.color }
            : prev,
        );
        onToast(i18n.t('workspace:toast.sectionUpdated', { name: section.name }));
        return section;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.updateSection');
        return null;
      }
    },
    [activeNotebookId, isSessionAlive, refreshGlobalMeta, onToast, reportError],
  );

  const deleteSection = useCallback(
    async (id: string) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        if (!(await ensureSavedBeforeAction())) return false;
        if (!isSessionAlive(reqEpoch)) return false;
        await notesApi.deleteSection(id);
        if (!isSessionAlive(reqEpoch)) return false;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return false;
        if (activeNotebookId) {
          const { sections: nextSecs } = await notesApi.listSections(activeNotebookId);
          if (!isSessionAlive(reqEpoch)) return false;
          setSections(nextSecs);
          if (activeSectionId === id) {
            await loadSectionPages(nextSecs[0]?.id ?? null);
          }
        }
        if (isSessionAlive(reqEpoch)) {
          onToast(i18n.t('workspace:toast.sectionDeleted'));
        }
        return true;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.deleteSection');
        return false;
      }
    },
    [activeNotebookId, activeSectionId, ensureSavedBeforeAction, isSessionAlive, refreshGlobalMeta, loadSectionPages, onToast, reportError],
  );

  const reorderSections = useCallback(
    async (notebookId: string, orderedIds: string[]) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      // Optimistic local update for snappy drag-and-drop
      setSections((prev) => {
        const byId = new Map(prev.map((s) => [s.id, s]));
        const next: SectionItem[] = [];
        for (const id of orderedIds) {
          const item = byId.get(id);
          if (item) next.push(item);
        }
        for (const s of prev) {
          if (!orderedIds.includes(s.id)) next.push(s);
        }
        return next;
      });
      try {
        const res = await notesApi.reorderSections(notebookId, orderedIds);
        if (!isSessionAlive(reqEpoch)) return;
        setSections(res.sections);
        await refreshGlobalMeta();
      } catch (err) {
        if (!isSessionAlive(reqEpoch)) return;
        reportError(err, 'workspace:errors.reorderSections');
        const { sections: fresh } = await notesApi.listSections(notebookId).catch(() => ({ sections: [] }));
        if (!isSessionAlive(reqEpoch)) return;
        if (fresh.length > 0) setSections(fresh);
      }
    },
    [isSessionAlive, refreshGlobalMeta, reportError],
  );

  // For actions other than move/reorder that show a fresh list: if a move/reorder settled
  // while reading, the list read may predate it, so read again. Claiming the list makes a
  // move/reorder still in flight skip its response and catch up once all settle.
  const readPageListForWrite = useCallback(async (sectionId: string) => {
    for (let attempt = 0; ; attempt += 1) {
      const startSeq = pageListMutationSeqRef.current;
      const startSettled = pageListSettledSeqRef.current;
      const { pages: fresh } = await notesApi.listPages(sectionId);
      const unchanged =
        pageListMutationSeqRef.current === startSeq &&
        pageListSettledSeqRef.current === startSettled;
      if (unchanged || attempt >= 2) {
        pageListMutationSeqRef.current += 1;
        return fresh;
      }
    }
  }, []);

  const createPage = useCallback(
    async (sectionId: string, parentPageId: string | null = null) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        if (!(await ensureSavedBeforeAction())) return null;
        if (!isSessionAlive(reqEpoch)) return null;
        // Strictly empty title & empty body — placeholders render via input/textarea placeholder
        const { page } = await notesApi.createPage(sectionId, {
          title: '',
          parentPageId,
        });
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        if (activeNotebookId) {
          const { sections: nextSecs } = await notesApi.listSections(activeNotebookId);
          if (!isSessionAlive(reqEpoch)) return null;
          setSections(nextSecs);
        }
        const nextPages = await readPageListForWrite(sectionId);
        if (!isSessionAlive(reqEpoch)) return null;
        setActiveSectionId(sectionId);
        setPages(nextPages);
        if (drainRef.current.hasPendingForOtherPage(page.id)) {
          const preSwapOk = await ensureSavedBeforeAction();
          if (!preSwapOk || !isSessionAlive(reqEpoch)) {
            if (isSessionAlive(reqEpoch)) {
              onToast(i18n.t('workspace:toast.pageCreatedStayOnCurrent'));
            }
            return page;
          }
        }
        setRemoteConflict(null);
        pageBaseUpdatedAtRef.current.set(page.id, page.updatedAt);
        baseUpdatedAtRef.current = { pageId: page.id, updatedAt: page.updatedAt };
        setActivePageId(page.id);
        setActivePage(page);
        if (!drainRef.current.hasPending()) {
          setSyncStatus('synced');
        }
        onToast(
          parentPageId
            ? i18n.t('workspace:toast.subpageCreated')
            : i18n.t('workspace:toast.pageCreated'),
        );
        return page;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.createPage');
        return null;
      }
    },
    [
      activeNotebookId,
      ensureSavedBeforeAction,
      isSessionAlive,
      refreshGlobalMeta,
      readPageListForWrite,
      onToast,
      reportError,
    ],
  );

  const togglePinPage = useCallback(
    async (pageId: string, nextPinned: boolean) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const { page } = await notesApi.updatePage(pageId, { isPinned: nextPinned });
        if (!isSessionAlive(reqEpoch)) return null;
        pageBaseUpdatedAtRef.current.set(page.id, page.updatedAt);
        if (baseUpdatedAtRef.current?.pageId === pageId) {
          baseUpdatedAtRef.current = { pageId: page.id, updatedAt: page.updatedAt };
        }
        setPages((prev) =>
          prev.map((p) =>
            p.id === pageId ? { ...p, isPinned: page.isPinned, updatedAt: page.updatedAt } : p,
          ),
        );
        setActivePage((prev) =>
          prev && prev.id === pageId
            ? { ...prev, isPinned: page.isPinned, updatedAt: page.updatedAt }
            : prev,
        );
        const { pages: nextPinnedList } = await notesApi.listPinnedPages();
        if (!isSessionAlive(reqEpoch)) return null;
        setPinnedPages(nextPinnedList);
        onToast(page.isPinned ? i18n.t('workspace:toast.pinned') : i18n.t('workspace:toast.unpinned'));
        return page;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.togglePin');
        return null;
      }
    },
    [isSessionAlive, onToast, reportError],
  );

  // Once overlapping moves/reorders have all settled, re-read from the server what a skipped
  // (stale) response may have carried: the section's list and the open page's position
  const reconcileAfterPageListMutations = useCallback(async () => {
    const reqEpoch = drainRef.current.getSessionEpoch();
    const curSecId = activeSectionIdRef.current;
    // Logged out or moved on to another section: that load is fresh, nothing to catch up
    const gone = () => !isSessionAlive(reqEpoch) || activeSectionIdRef.current !== curSecId;
    try {
      for (;;) {
        const startSeq = pageListMutationSeqRef.current;
        const superseded = () => pageListMutationSeqRef.current !== startSeq;
        const fresh = curSecId ? (await notesApi.listPages(curSecId)).pages : null;
        const active = activePageRef.current;
        const page =
          active && !gone() && !superseded() ? (await notesApi.getPage(active.id)).page : null;
        if (gone()) return;
        if (superseded()) {
          // The list changed again while reading. A move/reorder still running catches up
          // when it ends; if it has already ended, read again now
          if (pageListPendingRef.current > 0) {
            pageListSkippedRef.current = true;
            return;
          }
          continue;
        }
        if (fresh) setPages(fresh);
        if (!page || activePageIdRef.current !== page.id || page.isDeleted) return;
        setActivePage((prev) => (prev && prev.id === page.id ? withPagePlacement(prev, page) : prev));
        // This device moved the open page out of the section on screen: as after a single move,
        // stay in the section and open its first page
        if (curSecId && page.sectionId !== curSecId) {
          await loadPageDetail(fresh?.[0]?.id ?? null);
        }
        return;
      }
    } catch {
      // Background catch-up only; the next sidebar refresh will retry
    }
  }, [isSessionAlive, loadPageDetail]);

  // Takes a place in the send queue at the moment the user acts, before any save it waits for:
  // the next drag is planned on this one's optimistic result, so it must reach the server
  // after it, and be dropped if this one is not sent or fails
  const reservePageListTurn = useCallback(() => {
    pageListSendQueueRef.current ??= createOrderedSendQueue();
    return pageListSendQueueRef.current.reserve();
  }, []);

  const beginPageListMutation = useCallback(() => {
    pageListPendingRef.current += 1;
    return ++pageListMutationSeqRef.current;
  }, []);

  const endPageListMutation = useCallback(
    (skippedStaleResponse: boolean) => {
      if (skippedStaleResponse) pageListSkippedRef.current = true;
      pageListPendingRef.current -= 1;
      pageListSettledSeqRef.current += 1;
      if (pageListPendingRef.current === 0 && pageListSkippedRef.current) {
        pageListSkippedRef.current = false;
        void reconcileAfterPageListMutations();
      }
    },
    [reconcileAfterPageListMutations],
  );

  const movePage = useCallback(
    async (
      pageId: string,
      target: PageMoveRequest,
      options?: { optimisticPages?: PageSummary[] },
    ) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      const turn = reservePageListTurn();
      let mutationSeq = -1;
      const isLatestMutation = () => pageListMutationSeqRef.current === mutationSeq;
      let appliedOptimistic = false;
      let skippedStale = false;
      // The list as shown before the optimistic update, and its section: restored if the move
      // fails offline while that section is still on screen
      let listBefore: PageSummary[] | null = null;
      let listBeforeSecId: string | null = null;
      // Set once the server has accepted the move: a later refresh failing does not undo it
      let committed: Awaited<ReturnType<typeof notesApi.movePage>> | null = null;
      const toastMoved = (res: NonNullable<typeof committed>) => {
        const { page } = res;
        if (res.previousSectionId !== page.sectionId) {
          onToast(
            i18n.t('workspace:toast.pageMoved', {
              sectionName: page.sectionName || i18n.t('workspace:section.targetFallback'),
            }),
          );
        } else if (page.parentPageId) {
          const parentTitle = res.pages.find((p) => p.id === page.parentPageId)?.title;
          onToast(
            i18n.t('workspace:toast.pageNested', {
              title: parentTitle || i18n.t('workspace:page.untitled'),
            }),
          );
        } else {
          onToast(i18n.t('workspace:toast.pagePromoted'));
        }
      };
      try {
        // Show the result at once, before waiting for a draft save: a next drag must be planned
        // on this one's result, as its request will also be sent after this one
        mutationSeq = beginPageListMutation();
        if (options?.optimisticPages) {
          listBefore = pagesRef.current;
          listBeforeSecId = activeSectionIdRef.current;
          setPages(options.optimisticPages);
          appliedOptimistic = true;
        }
        if (!(await ensureSavedBeforeAction()) || !isSessionAlive(reqEpoch)) {
          // Not sent, so drop what was queued on top of it too. Take the optimistic tree back,
          // or, if a later move/reorder already owns the list, re-read it once all settle.
          turn.abort();
          if (isSessionAlive(reqEpoch)) {
            skippedStale = true;
            if (
              appliedOptimistic &&
              isLatestMutation() &&
              listBefore &&
              activeSectionIdRef.current === listBeforeSecId
            ) {
              setPages(listBefore);
            }
          }
          return null;
        }
        const res = await turn.send(() => {
          // Queued behind slow requests: the user may have logged out (or in again) meanwhile
          if (!isSessionAlive(reqEpoch)) return Promise.reject(new SendCancelledError());
          return notesApi.movePage(pageId, target);
        });
        committed = res;
        if (!isSessionAlive(reqEpoch)) return null;
        const { page } = res;
        const crossSection = res.previousSectionId !== page.sectionId;

        const curSecId = activeSectionIdRef.current;
        let nextPages: PageSummary[] | null = null;
        if (curSecId === page.sectionId) {
          nextPages = res.pages;
        } else if (curSecId) {
          nextPages = (await notesApi.listPages(curSecId)).pages;
          if (!isSessionAlive(reqEpoch)) return null;
          // Switched section meanwhile: that load already owns the list
          if (activeSectionIdRef.current !== curSecId) nextPages = null;
        }
        // A later move or reorder already owns the list; once all settle, the skipped
        // result is re-read from the server (endPageListMutation)
        if (nextPages) {
          if (isLatestMutation()) setPages(nextPages);
          else skippedStale = true;
        }

        if (crossSection) {
          await refreshGlobalMeta();
          if (!isSessionAlive(reqEpoch)) return null;
          const nbId = activeNotebookIdRef.current;
          if (nbId) {
            const { sections: nextSecs } = await notesApi.listSections(nbId);
            if (!isSessionAlive(reqEpoch)) return null;
            setSections(nextSecs);
          }
        }

        // The move leaves updated_at alone, so only the open page's tree position needs syncing.
        // Like the list, only the latest move/reorder may touch it, or a slow response could undo a newer one.
        const active = activePageRef.current;
        if (active && !isLatestMutation()) skippedStale = true;
        if (active && isLatestMutation()) {
          const placed = res.pages.find((p) => p.id === active.id);
          if (placed) {
            setActivePage((prev) =>
              prev && prev.id === placed.id ? withPagePlacement(prev, placed) : prev,
            );
          }
          if (
            res.movedPageIds.includes(active.id) &&
            crossSection &&
            curSecId &&
            curSecId !== page.sectionId
          ) {
            await loadPageDetail(nextPages?.[0]?.id ?? null);
            if (!isSessionAlive(reqEpoch)) return null;
          }
        }

        toastMoved(res);
        return res;
      } catch (err) {
        if (!isSessionAlive(reqEpoch)) return null;
        if (committed) {
          // The move is done; only refreshing around it failed. Report it as done (a retry
          // would move the page again) and re-read the list once all moves settle.
          skippedStale = true;
          toastMoved(committed);
          if (committed.previousSectionId !== committed.page.sectionId) {
            // Section counts and pinned entries still point at the old section: retry them
            void (async () => {
              try {
                await refreshGlobalMeta();
                const nbId = activeNotebookIdRef.current;
                if (!nbId || !isSessionAlive(reqEpoch)) return;
                const { sections: nextSecs } = await notesApi.listSections(nbId);
                if (isSessionAlive(reqEpoch) && activeNotebookIdRef.current === nbId) {
                  setSections(nextSecs);
                }
              } catch {
                // Next sidebar refresh catches up
              }
            })();
          }
          return committed;
        }
        // Dropped because an earlier move/reorder failed: that one already reported it
        if (!(err instanceof SendCancelledError)) reportError(err, 'workspace:errors.movePage');
        const curSecId = activeSectionIdRef.current;
        if (appliedOptimistic && !isLatestMutation()) skippedStale = true;
        if (appliedOptimistic && curSecId && isLatestMutation()) {
          const { pages: fresh } = await notesApi.listPages(curSecId).catch(() => ({ pages: null }));
          if (
            isSessionAlive(reqEpoch) &&
            isLatestMutation() &&
            activeSectionIdRef.current === curSecId
          ) {
            // Still offline: at least drop the tree the server never accepted
            const rollback = fresh ?? (listBeforeSecId === curSecId ? listBefore : null);
            if (rollback) setPages(rollback);
          } else if (isSessionAlive(reqEpoch)) {
            // Another move/reorder took the list while re-reading (it may even have been
            // dropped without touching it): leave the rollback to the catch-up once all settle
            skippedStale = true;
          }
        }
        return null;
      } finally {
        turn.release();
        if (mutationSeq !== -1) endPageListMutation(skippedStale);
      }
    },
    [
      ensureSavedBeforeAction,
      isSessionAlive,
      refreshGlobalMeta,
      loadPageDetail,
      onToast,
      reportError,
      reservePageListTurn,
      beginPageListMutation,
      endPageListMutation,
    ],
  );

  const movePageToSection = useCallback(
    (pageId: string, targetSectionId: string) =>
      movePage(pageId, { sectionId: targetSectionId, parentPageId: null }),
    [movePage],
  );

  const softDeletePage = useCallback(
    async (pageId: string) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        if (!(await ensureSavedBeforeAction())) return false;
        if (!isSessionAlive(reqEpoch)) return false;
        await notesApi.deletePage(pageId, false);
        if (!isSessionAlive(reqEpoch)) return false;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return false;
        if (activeNotebookId) {
          const { sections: nextSecs } = await notesApi.listSections(activeNotebookId);
          if (!isSessionAlive(reqEpoch)) return false;
          setSections(nextSecs);
        }
        if (activeSectionId) {
          const nextPages = await readPageListForWrite(activeSectionId);
          if (!isSessionAlive(reqEpoch)) return false;
          setPages(nextPages);
          if (activePageId === pageId) {
            await loadPageDetail(nextPages[0]?.id ?? null);
          }
        } else if (activePageId === pageId) {
          setActivePageId(null);
          setActivePage(null);
        }
        if (isSessionAlive(reqEpoch)) {
          onToast(i18n.t('workspace:toast.movedToTrash'));
        }
        return true;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.deletePage');
        return false;
      }
    },
    [activeNotebookId, activeSectionId, activePageId, ensureSavedBeforeAction, isSessionAlive, refreshGlobalMeta, readPageListForWrite, loadPageDetail, onToast, reportError],
  );

  const restorePage = useCallback(
    async (pageId: string) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        const { page } = await notesApi.updatePage(pageId, { isDeleted: false });
        if (!isSessionAlive(reqEpoch)) return null;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return null;
        if (activeNotebookId) {
          const { sections: nextSecs } = await notesApi.listSections(activeNotebookId);
          if (!isSessionAlive(reqEpoch)) return null;
          setSections(nextSecs);
        }
        if (activeSectionId === page.sectionId) {
          const nextPages = await readPageListForWrite(activeSectionId);
          if (!isSessionAlive(reqEpoch)) return null;
          setPages(nextPages);
        }
        onToast(
          i18n.t('workspace:toast.pageRestored', {
            title: page.title || i18n.t('workspace:page.untitled'),
          }),
        );
        return page;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.restorePage');
        return null;
      }
    },
    [activeNotebookId, activeSectionId, isSessionAlive, refreshGlobalMeta, readPageListForWrite, onToast, reportError],
  );

  const permanentDeletePage = useCallback(
    async (pageId: string) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      try {
        await notesApi.deletePage(pageId, true);
        if (!isSessionAlive(reqEpoch)) return false;
        await refreshGlobalMeta();
        if (!isSessionAlive(reqEpoch)) return false;
        onToast(i18n.t('workspace:toast.pageDeletedPermanently'));
        return true;
      } catch (err) {
        if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.permanentDeletePage');
        return false;
      }
    },
    [isSessionAlive, refreshGlobalMeta, onToast, reportError],
  );

  const emptyTrash = useCallback(async () => {
    const reqEpoch = drainRef.current.getSessionEpoch();
    try {
      const res = await notesApi.emptyTrash();
      if (!isSessionAlive(reqEpoch)) return false;
      await refreshGlobalMeta();
      if (!isSessionAlive(reqEpoch)) return false;
      onToast(i18n.t('workspace:toast.trashEmptied', { count: res.deletedCount }));
      return true;
    } catch (err) {
      if (isSessionAlive(reqEpoch)) reportError(err, 'workspace:errors.emptyTrash');
      return false;
    }
  }, [isSessionAlive, refreshGlobalMeta, onToast, reportError]);

  const reorderPages = useCallback(
    async (sectionId: string, orderedIds: string[]) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      const turn = reservePageListTurn();
      const mutationSeq = beginPageListMutation();
      let skippedStale = false;
      // Apply a response only if no later move/reorder started and the section is still shown
      const mayWriteList = () => {
        const ok =
          isSessionAlive(reqEpoch) &&
          pageListMutationSeqRef.current === mutationSeq &&
          activeSectionIdRef.current === sectionId;
        // A logged-out or switched session has nothing to catch up on
        if (!ok && isSessionAlive(reqEpoch)) skippedStale = true;
        return ok;
      };
      // The list as shown before the optimistic update, restored if the reorder fails offline
      const listBefore = pagesRef.current;
      // Optimistic local update for snappy drag-and-drop
      setPages((prev) => {
        const byId = new Map(prev.map((p) => [p.id, p]));
        const next: PageSummary[] = [];
        for (const id of orderedIds) {
          const item = byId.get(id);
          if (item) next.push(item);
        }
        for (const p of prev) {
          if (!orderedIds.includes(p.id)) next.push(p);
        }
        // Mirror the server: subpages always stay directly under their parent
        const nextById = new Map(next.map((p) => [p.id, p]));
        return groupPageOrder(next).map((id) => nextById.get(id)!);
      });
      try {
        const res = await turn.send(() => {
          // Queued behind slow requests: the user may have logged out (or in again) meanwhile
          if (!isSessionAlive(reqEpoch)) return Promise.reject(new SendCancelledError());
          return notesApi.reorderPages(sectionId, orderedIds);
        });
        if (mayWriteList()) setPages(res.pages);
      } catch (err) {
        if (!isSessionAlive(reqEpoch)) return;
        if (!(err instanceof SendCancelledError)) {
          reportError(err, 'workspace:errors.reorderPages');
        }
        if (!mayWriteList()) return;
        const { pages: fresh } = await notesApi.listPages(sectionId).catch(() => ({ pages: null }));
        if (mayWriteList()) setPages(fresh ?? listBefore);
      } finally {
        turn.release();
        endPageListMutation(skippedStale);
      }
    },
    [isSessionAlive, reportError, reservePageListTurn, beginPageListMutation, endPageListMutation],
  );

  // ==================== Multi-device Realtime Sync (SSE) ====================

  const applyRemotePageDetail = useCallback((serverPage: PageDetail, notifyToast?: string) => {
    pageBaseUpdatedAtRef.current.set(serverPage.id, serverPage.updatedAt);
    baseUpdatedAtRef.current = { pageId: serverPage.id, updatedAt: serverPage.updatedAt };
    setActivePage(serverPage);
    setPages((prev) =>
      prev.map((p) =>
        p.id === serverPage.id
          ? {
              ...p,
              title: serverPage.title,
              preview: serverPage.preview,
              isPinned: serverPage.isPinned,
              sectionId: serverPage.sectionId,
              notebookId: serverPage.notebookId,
              updatedAt: serverPage.updatedAt,
            }
          : p,
      ),
    );
    setPinnedPages((prev) =>
      prev.map((p) =>
        p.id === serverPage.id
          ? {
              ...p,
              title: serverPage.title,
              preview: serverPage.preview,
              isPinned: serverPage.isPinned,
              updatedAt: serverPage.updatedAt,
            }
          : p,
      ),
    );
    setSyncStatus('synced');
    setRemoteRevision((v) => v + 1);
    setAttachmentRevision((v) => v + 1);
    if (notifyToast) {
      onToast(notifyToast);
    }
  }, [onToast]);

  const syncSidebarQuietly = useCallback(async () => {
    const syncEpoch = drainRef.current.getSessionEpoch();
    try {
      const { notebooks: nextNbs, allSections: nextAllSecs } = await refreshGlobalMeta();
      if (!isSessionAlive(syncEpoch)) return;
      const curNbId = activeNotebookIdRef.current;
      const curSecId = activeSectionIdRef.current;
      const pendingDrafts = drainRef.current.getAllPending();
      const pendingByPageId = new Map(pendingDrafts.map((d) => [d.pageId, d]));
      const hasDraft = pendingDrafts.length > 0;

      const nbStillExists = curNbId && nextNbs.some((n) => n.id === curNbId);
      if (nbStillExists) {
        const { sections: nextSecs } = await notesApi.listSections(curNbId);
        // Navigated meanwhile (e.g. followed the open page to another section): that load is newer
        if (!isSessionAlive(syncEpoch) || activeNotebookIdRef.current !== curNbId) return;
        setSections(nextSecs);
        const secStillExists = curSecId && nextSecs.some((s) => s.id === curSecId);
        if (secStillExists) {
          const startSeq = pageListMutationSeqRef.current;
          const startSettled = pageListSettledSeqRef.current;
          const { pages: nextPages } = await notesApi.listPages(curSecId);
          if (!isSessionAlive(syncEpoch)) return;
          // Skip the list (not the rest of the sync) if it is no longer the newest: the user
          // switched section, or a local move/reorder ran during the read and its own result
          // (or the catch-up after it) is newer
          const listSuperseded =
            activeSectionIdRef.current !== curSecId ||
            pageListPendingRef.current > 0 ||
            pageListMutationSeqRef.current !== startSeq ||
            pageListSettledSeqRef.current !== startSettled;
          if (pageListPendingRef.current > 0) {
            pageListSkippedRef.current = true;
          } else if (listSuperseded && activeSectionIdRef.current === curSecId) {
            // The overlapping change already settled: read once more so this refresh's news lands
            void reconcileAfterPageListMutations();
          }
          if (!listSuperseded) {
            setPages(
              hasDraft
                ? nextPages.map((p) => {
                    const d = pendingByPageId.get(p.id);
                    return d
                      ? {
                          ...p,
                          title: d.title,
                          preview: d.contentText.replace(/\s+/g, ' ').trim().slice(0, 120),
                        }
                      : p;
                  })
                : nextPages,
            );
          }
        } else if (curSecId && !hasDraft && !isEditorActive()) {
          const fallbackSecId = nextSecs[0]?.id ?? null;
          setActiveSectionId(fallbackSecId);
          if (fallbackSecId) {
            const { pages: fallbackPages } = await notesApi.listPages(fallbackSecId);
            if (!isSessionAlive(syncEpoch)) return;
            setPages(fallbackPages);
            const fallbackPageId = fallbackPages[0]?.id ?? null;
            if (fallbackPageId) {
              const { page } = await notesApi.getPage(fallbackPageId);
              if (!isSessionAlive(syncEpoch)) return;
              pageBaseUpdatedAtRef.current.set(page.id, page.updatedAt);
              baseUpdatedAtRef.current = { pageId: page.id, updatedAt: page.updatedAt };
              setActivePageId(page.id);
              setActivePage(page);
              setSyncStatus('synced');
            } else {
              baseUpdatedAtRef.current = null;
              setActivePageId(null);
              setActivePage(null);
            }
          } else {
            setPages([]);
            baseUpdatedAtRef.current = null;
            setActivePageId(null);
            setActivePage(null);
          }
        }
      } else if (curNbId && !hasDraft && !isEditorActive()) {
        const fallbackNbId = nextNbs[0]?.id ?? null;
        if (fallbackNbId) {
          await selectNotebook(fallbackNbId);
        } else {
          setActiveNotebookId(null);
          setSections([]);
          setActiveSectionId(null);
          setPages([]);
          baseUpdatedAtRef.current = null;
          setActivePageId(null);
          setActivePage(null);
        }
      }

      // Sync section name/color on activePage if renamed on another device
      const curPage = activePageRef.current;
      if (curPage) {
        const matchedSec = nextAllSecs.find((s) => s.id === curPage.sectionId);
        if (
          matchedSec &&
          (matchedSec.name !== curPage.sectionName || matchedSec.color !== curPage.sectionColor)
        ) {
          setActivePage((prev) =>
            prev && prev.sectionId === matchedSec.id
              ? { ...prev, sectionName: matchedSec.name, sectionColor: matchedSec.color }
              : prev,
          );
        }
      }
    } catch {
      // Quietly ignore transient network hiccups during background refresh
    }
  }, [refreshGlobalMeta, selectNotebook, reconcileAfterPageListMutations]);

  const scheduleSidebarRefresh = useCallback(() => {
    if (sidebarRefreshTimerRef.current !== null) {
      window.clearTimeout(sidebarRefreshTimerRef.current);
    }
    sidebarRefreshTimerRef.current = window.setTimeout(() => {
      sidebarRefreshTimerRef.current = null;
      void syncSidebarQuietly();
    }, 180);
  }, [syncSidebarQuietly]);

  const handleRemoteActivePageDeleted = useCallback(
    async (pageId: string, permanent?: boolean) => {
      if (activePageIdRef.current !== pageId) return;
      const hasLocalChanges =
        drainRef.current.hasPending() ||
        syncStatusRef.current === 'dirty' ||
        syncStatusRef.current === 'saving' ||
        syncStatusRef.current === 'error';
      const conservativeBlocked =
        hasLocalChanges || isEditorActive() || remoteConflictRef.current !== null;

      if (conservativeBlocked) {
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        setRemoteConflict({
          kind: 'deleted',
          pageId,
          hasLocalChanges,
          serverPage: null,
          permanent,
          detectedAt: Date.now(),
        });
        pushAppNotification({
          titleKey: 'workspace:sync.remoteDeletedTitle',
          bodyKey: permanent
            ? 'workspace:sync.remoteDeletedBodyPermanent'
            : 'workspace:sync.remoteDeletedBodyTrash',
          bodyParams: { title: activePageRef.current?.title || i18n.t('workspace:page.untitled') },
          category: 'sync',
          severity: 'critical',
          dedupeKey: `sync:conflict-deleted:${pageId}`,
          persist: false,
          expectedUserId: sessionUserIdRef.current ?? undefined,
        });
        return;
      }

      const reqEpoch = drainRef.current.getSessionEpoch();
      await syncSidebarQuietly();
      if (!isSessionAlive(reqEpoch) || activePageIdRef.current !== pageId) return;
      const curSecId = activeSectionIdRef.current;
      if (curSecId) {
        const { pages: nextPages } = await notesApi.listPages(curSecId).catch(() => ({ pages: [] }));
        if (!isSessionAlive(reqEpoch)) return;
        setPages(nextPages);
        const nextId = nextPages[0]?.id ?? null;
        if (nextId) {
          await loadPageDetail(nextId);
        } else {
          baseUpdatedAtRef.current = null;
          setActivePageId(null);
          setActivePage(null);
        }
      } else {
        baseUpdatedAtRef.current = null;
        setActivePageId(null);
        setActivePage(null);
      }
      if (isSessionAlive(reqEpoch)) {
        onToast(
          permanent
            ? i18n.t('workspace:sync.toastRemoteDeletedPermanent')
            : i18n.t('workspace:sync.toastRemoteDeletedTrash'),
        );
      }
    },
    [isSessionAlive, loadPageDetail, onToast, syncSidebarQuietly],
  );

  // A move on another device keeps updated_at, so pull only the open page's tree position
  const refreshActivePagePlacement = useCallback(async () => {
    const pageId = activePageIdRef.current;
    if (!pageId) return;
    const reqEpoch = drainRef.current.getSessionEpoch();
    const lookupSeq = ++placementSeqRef.current;
    const startNbId = activeNotebookIdRef.current;
    const startSecId = activeSectionIdRef.current;
    try {
      const { page } = await notesApi.getPage(pageId);
      if (
        !isSessionAlive(reqEpoch) ||
        activePageIdRef.current !== pageId ||
        placementSeqRef.current !== lookupSeq
      ) {
        return;
      }
      setActivePage((prev) => (prev && prev.id === page.id ? withPagePlacement(prev, page) : prev));
      if (page.isDeleted || page.sectionId === activeSectionIdRef.current) return;
      // The user navigated while this was in flight: do not pull them back
      if (
        activeNotebookIdRef.current !== startNbId ||
        activeSectionIdRef.current !== startSecId
      ) {
        return;
      }
      // The open page now lives in another section: follow it, so the list, the editor and
      // "add subpage" all point at the same section. The open page itself is not reloaded.
      if (page.notebookId !== activeNotebookIdRef.current) {
        await selectNotebook(page.notebookId, page.sectionId, page.id);
      } else {
        await loadSectionPages(page.sectionId, page.id);
      }
    } catch {
      // A deleted page is handled by its own event; ignore transient failures here
    }
  }, [isSessionAlive, loadSectionPages, selectNotebook]);

  const checkActivePageRemoteUpdate = useCallback(
    async (targetPageId?: string | null, hintUpdatedAt?: number) => {
      const reqEpoch = drainRef.current.getSessionEpoch();
      const pageId = targetPageId ?? activePageIdRef.current;
      if (!pageId || activePageIdRef.current !== pageId) return;

      if (
        hintUpdatedAt !== undefined &&
        baseUpdatedAtRef.current?.pageId === pageId &&
        hintUpdatedAt <= baseUpdatedAtRef.current.updatedAt
      ) {
        return;
      }

      let serverPage: PageDetail;
      try {
        const res = await notesApi.getPage(pageId);
        serverPage = res.page;
      } catch (err) {
        if (!isSessionAlive(reqEpoch)) return;
        if (err instanceof ApiError && err.status === 404) {
          await handleRemoteActivePageDeleted(pageId, true);
        }
        return;
      }

      // User may have switched accounts or pages while fetching
      if (!isSessionAlive(reqEpoch) || activePageIdRef.current !== pageId) return;

      if (serverPage.isDeleted) {
        await handleRemoteActivePageDeleted(pageId, false);
        return;
      }

      if (
        baseUpdatedAtRef.current?.pageId === pageId &&
        serverPage.updatedAt <= baseUpdatedAtRef.current.updatedAt
      ) {
        return;
      }

      const current = activePageRef.current;
      const contentChanged =
        !current ||
        serverPage.title !== current.title ||
        serverPage.contentJson !== current.contentJson ||
        serverPage.contentText !== current.contentText;

      if (!contentChanged) {
        // Only metadata (pin/section/updatedAt) changed — sync silently without interrupting
        pageBaseUpdatedAtRef.current.set(serverPage.id, serverPage.updatedAt);
        baseUpdatedAtRef.current = { pageId: serverPage.id, updatedAt: serverPage.updatedAt };
        setActivePage((prev) =>
          prev && prev.id === serverPage.id
            ? {
                ...prev,
                isPinned: serverPage.isPinned,
                sectionId: serverPage.sectionId,
                parentPageId: serverPage.parentPageId,
                notebookId: serverPage.notebookId,
                sectionName: serverPage.sectionName ?? prev.sectionName,
                sectionColor: serverPage.sectionColor ?? prev.sectionColor,
                updatedAt: serverPage.updatedAt,
              }
            : prev,
        );
        return;
      }

      const hasLocalChanges =
        drainRef.current.hasPending() ||
        syncStatusRef.current === 'dirty' ||
        syncStatusRef.current === 'saving' ||
        syncStatusRef.current === 'error';

      const conservativeBlocked =
        hasLocalChanges || isEditorActive() || remoteConflictRef.current !== null;

      if (!conservativeBlocked) {
        applyRemotePageDetail(serverPage, i18n.t('workspace:sync.toastRemoteSynced'));
        return;
      }

      // Conservative mode: pause auto-save and ask the user via modal
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setRemoteConflict((prev) => ({
        kind: 'updated',
        pageId: serverPage.id,
        hasLocalChanges: (prev?.pageId === serverPage.id ? prev.hasLocalChanges : false) || hasLocalChanges,
        serverPage,
        detectedAt: Date.now(),
      }));
      pushAppNotification({
        titleKey: 'notifications:items.syncConflictTitle',
        bodyKey: 'workspace:sync.conflictModifiedBody',
        bodyParams: { title: serverPage.title || i18n.t('workspace:page.untitled') },
        category: 'sync',
        severity: 'critical',
        dedupeKey: `sync:conflict:${serverPage.id}`,
        persist: false,
        expectedUserId: sessionUserIdRef.current ?? undefined,
      });
    },
    [applyRemotePageDetail, handleRemoteActivePageDeleted, isSessionAlive],
  );

  const resolveConflictLoadRemote = useCallback(async () => {
    const reqEpoch = drainRef.current.getSessionEpoch();
    const conflict = remoteConflictRef.current;
    if (!conflict) return;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    drainRef.current.clear(conflict.pageId);
    setRemoteConflict(null);

    if (conflict.kind === 'deleted') {
      await syncSidebarQuietly();
      if (!isSessionAlive(reqEpoch)) return;
      const curSecId = activeSectionIdRef.current;
      if (curSecId) {
        const { pages: nextPages } = await notesApi.listPages(curSecId).catch(() => ({ pages: [] }));
        if (!isSessionAlive(reqEpoch)) return;
        setPages(nextPages);
        const nextId = nextPages[0]?.id ?? null;
        if (nextId) {
          await loadPageDetail(nextId);
        } else {
          baseUpdatedAtRef.current = null;
          setActivePageId(null);
          setActivePage(null);
          setSyncStatus('synced');
        }
      } else {
        baseUpdatedAtRef.current = null;
        setActivePageId(null);
        setActivePage(null);
        setSyncStatus('synced');
      }
      if (isSessionAlive(reqEpoch)) {
        onToast(i18n.t('workspace:sync.toastClosedDeleted'));
      }
      return;
    }

    // Fetch freshest copy in case another update happened while modal was open
    let latestPage = conflict.serverPage;
    try {
      const res = await notesApi.getPage(conflict.pageId);
      latestPage = res.page;
    } catch {
      // fallback to conflict.serverPage
    }

    if (
      isSessionAlive(reqEpoch) &&
      latestPage &&
      activePageIdRef.current === latestPage.id
    ) {
      applyRemotePageDetail(latestPage, i18n.t('workspace:sync.toastLoadedRemote'));
      scheduleSidebarRefresh();
    }
  }, [applyRemotePageDetail, isSessionAlive, loadPageDetail, onToast, scheduleSidebarRefresh, syncSidebarQuietly]);

  const resolveConflictKeepLocal = useCallback(async () => {
    const conflict = remoteConflictRef.current;
    if (!conflict) return;
    setRemoteConflict(null);

    if (conflict.kind === 'deleted') {
      return;
    }

    if (!conflict.hasLocalChanges) {
      // User had focus in editor with no local edits and chose to defer update for now.
      // baseUpdatedAtRef remains unchanged so any later save will re-check for conflict.
      return;
    }

    const cur = activePageRef.current;
    if (!cur || cur.id !== conflict.pageId) return;

    drainRef.current.enqueue({
      pageId: cur.id,
      title: cur.title,
      contentJson: cur.contentJson,
      contentText: cur.contentText,
    });
    const outcome = await flushPendingSave({ force: true });
    if (outcome === 'saved') {
      onToast(i18n.t('workspace:sync.toastKeptLocal'));
    }
  }, [flushPendingSave, onToast]);

  // Subscribe to realtime events (SSE on Node/Docker, WebSocket Hibernation on Cloudflare)
  // & catch up on reconnect / visibility restore
  useEffect(() => {
    if (!enabled) return;

    const myClientId = getClientId();
    let hasConnectedOnce = false;
    let needsCatchUp = false;
    let disposed = false;

    const catchUp = () => {
      scheduleSidebarRefresh();
      void checkActivePageRemoteUpdate();
      // A move missed while offline keeps updated_at, so the check above would not see it
      void refreshActivePagePlacement();
      setShareProbeSeq((prev) => prev + 1);
      void refreshActivePageShare(activePageRef.current?.id ?? null);
    };

    const onConnected = () => {
      if (hasConnectedOnce && needsCatchUp) {
        needsCatchUp = false;
        catchUp();
        onServerReconnectedRef.current?.();
      }
      hasConnectedOnce = true;
    };

    const onDisconnected = () => {
      if (hasConnectedOnce) {
        needsCatchUp = true;
      }
    };

    const handleWorkspaceEvent = (event: WorkspaceEvent) => {
      if (event.sourceClientId && event.sourceClientId === myClientId) {
        return;
      }
      // Another device changed the page tree while a local move/reorder is in flight: its
      // response may predate that change, so skip it and re-read once all have settled
      if (
        pageListPendingRef.current > 0 &&
        (event.type === 'pages.moved' ||
          event.type === 'pages.reordered' ||
          event.type === 'page.created' ||
          event.type === 'page.deleted' ||
          // a restore from the trash arrives as page.updated
          event.type === 'page.updated')
      ) {
        pageListMutationSeqRef.current += 1;
      }

      switch (event.type) {
        case 'page.updated':
          scheduleSidebarRefresh();
          if (event.pageId && event.pageId === activePageIdRef.current) {
            void checkActivePageRemoteUpdate(event.pageId, event.updatedAt);
          }
          break;
        case 'page.deleted':
          scheduleSidebarRefresh();
          if (event.pageId && event.pageId === activePageIdRef.current) {
            void handleRemoteActivePageDeleted(event.pageId, event.permanent);
          }
          break;
        case 'attachment.changed':
          if (event.pageId && event.pageId === activePageIdRef.current) {
            setAttachmentRevision((v) => v + 1);
          }
          break;
        case 'share.changed':
          setShareChangeEvent((prev) => ({ pageId: event.pageId ?? null, seq: prev.seq + 1 }));
          if (!event.pageId || event.pageId === activePageRef.current?.id) {
            void refreshActivePageShare(activePageRef.current?.id ?? null);
          }
          break;
        case 'pages.moved':
          scheduleSidebarRefresh();
          {
            // Besides the open page and its parent, a move can carry pages from older, deeper
            // trees along: re-check the open page whenever its section is involved
            const open = activePageRef.current;
            if (event.pageId && event.pageId === activePageIdRef.current) {
              void refreshActivePagePlacement();
            } else if (
              open &&
              (event.pageId === open.id ||
                event.pageId === open.parentPageId ||
                event.sectionId === open.sectionId ||
                event.previousSectionId === open.sectionId)
            ) {
              void refreshActivePagePlacement();
            }
          }
          break;
        case 'page.created':
        case 'pages.reordered':
        case 'section.changed':
        case 'notebook.changed':
          scheduleSidebarRefresh();
          break;
        case 'workspace.reload':
          setShareChangeEvent((prev) => ({ pageId: null, seq: prev.seq + 1 }));
          void refreshActivePageShare(activePageRef.current?.id ?? null);
          catchUp();
          break;
      }
    };

    const cleanups: Array<() => void> = [];

    if (realtimeTransport === 'ws' && typeof WebSocket !== 'undefined') {
      // Cloudflare: WebSocket Hibernation。'ping' 由边缘自动答复 'pong'，不唤醒 DO。
      let ws: WebSocket | null = null;
      let heartbeatTimer: number | null = null;
      let reconnectTimer: number | null = null;
      let pollTimer: number | null = null;
      let failedAttempts = 0;

      const stopHeartbeat = () => {
        if (heartbeatTimer !== null) {
          window.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      };

      const startPollingFallback = () => {
        // 连续握手失败（如企业代理拦截 WebSocket）：降级为轻量轮询，绝不在 DO 侧回退 SSE
        if (pollTimer !== null) return;
        pollTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') catchUp();
        }, WS_POLL_FALLBACK_MS);
      };

      const scheduleReconnect = () => {
        if (disposed || reconnectTimer !== null) return;
        failedAttempts += 1;
        if (failedAttempts >= WS_MAX_FAILURES_BEFORE_POLLING) startPollingFallback();
        const delay = Math.min(30_000, 1_000 * 2 ** Math.min(failedAttempts, 5)) + Math.random() * 500;
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delay);
      };

      const connect = () => {
        if (disposed) return;
        let opened = false;
        const socket = new WebSocket(eventsApi.getWsUrl());
        ws = socket;

        socket.addEventListener('open', () => {
          opened = true;
          stopHeartbeat();
          heartbeatTimer = window.setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) socket.send('ping');
          }, WS_HEARTBEAT_MS);
        });

        socket.addEventListener('message', (msg: MessageEvent) => {
          if (typeof msg.data !== 'string' || msg.data === 'pong') return;
          let payload: { kind?: string; event?: WorkspaceEvent };
          try {
            payload = JSON.parse(msg.data) as typeof payload;
          } catch {
            return;
          }
          if (payload.kind === 'connected') {
            failedAttempts = 0;
            if (pollTimer !== null) {
              window.clearInterval(pollTimer);
              pollTimer = null;
            }
            onConnected();
          } else if (payload.kind === 'workspace' && payload.event) {
            handleWorkspaceEvent(payload.event);
          }
        });

        socket.addEventListener('close', (evt: CloseEvent) => {
          stopHeartbeat();
          if (ws === socket) ws = null;
          if (disposed) return;
          onDisconnected();
          // 4001 会话已吊销 / 4003 账号停用：不再重连，交由下一次 API 401 处理登出
          if (evt.code === 4001 || evt.code === 4003) return;
          if (!opened) {
            scheduleReconnect();
          } else {
            failedAttempts = 0;
            scheduleReconnect();
          }
        });
      };

      connect();
      cleanups.push(() => {
        stopHeartbeat();
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
        if (pollTimer !== null) window.clearInterval(pollTimer);
        ws?.close(1000, 'client closed');
        ws = null;
      });
    } else if (typeof EventSource !== 'undefined') {
      const es = new EventSource(eventsApi.getStreamUrl(), { withCredentials: true });

      const onWorkspaceEvent = (msg: MessageEvent) => {
        let event: WorkspaceEvent;
        try {
          event = JSON.parse(String(msg.data)) as WorkspaceEvent;
        } catch {
          return;
        }
        handleWorkspaceEvent(event);
      };

      es.addEventListener('connected', onConnected);
      es.addEventListener('workspace', onWorkspaceEvent);
      es.addEventListener('error', onDisconnected);
      cleanups.push(() => {
        es.removeEventListener('connected', onConnected);
        es.removeEventListener('workspace', onWorkspaceEvent);
        es.removeEventListener('error', onDisconnected);
        es.close();
      });
    } else {
      return;
    }

    let wasHidden = document.visibilityState === 'hidden';
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        return;
      }
      if (wasHidden && document.visibilityState === 'visible') {
        wasHidden = false;
        catchUp();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      for (const fn of cleanups) fn();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (sidebarRefreshTimerRef.current !== null) {
        window.clearTimeout(sidebarRefreshTimerRef.current);
        sidebarRefreshTimerRef.current = null;
      }
    };
  }, [
    enabled,
    realtimeTransport,
    checkActivePageRemoteUpdate,
    handleRemoteActivePageDeleted,
    refreshActivePagePlacement,
    scheduleSidebarRefresh,
  ]);

  const reloadAll = useCallback(async () => {
    try {
      const { notebooks: nbs } = await refreshGlobalMeta();
      const targetNbId =
        activeNotebookId && nbs.some((n) => n.id === activeNotebookId)
          ? activeNotebookId
          : (nbs[0]?.id ?? null);
      activePageRef.current = null;
      await selectNotebook(targetNbId);
    } catch (err) {
      reportError(err, 'workspace:errors.refreshWorkspace');
    }
  }, [activeNotebookId, refreshGlobalMeta, selectNotebook, reportError]);

  const jumpToPage = useCallback(
    async (notebookId: string, sectionId: string, pageId: string) => {
      if (!(await ensureSavedBeforeAction())) return;
      if (notebookId !== activeNotebookId) {
        await selectNotebook(notebookId, sectionId, pageId);
      } else if (sectionId !== activeSectionId) {
        await loadSectionPages(sectionId, pageId);
      } else {
        await loadPageDetail(pageId);
      }
    },
    [activeNotebookId, activeSectionId, ensureSavedBeforeAction, selectNotebook, loadSectionPages, loadPageDetail],
  );

  const activeNotebook = notebooks.find((n) => n.id === activeNotebookId) ?? null;
  const activeSection = sections.find((s) => s.id === activeSectionId) ?? null;

  return {
    loading,
    notebooks,
    allSections,
    sections,
    pages,
    pinnedPages,
    trashPages,
    activeNotebookId,
    activeSectionId,
    activePageId,
    activeNotebook,
    activeSection,
    activePage,
    activePageShareState,
    commitActivePageShare,
    markActivePageShareUnknown,
    refreshActivePageShare,
    syncStatus,
    remoteRevision,
    attachmentRevision,
    shareChangeEvent,
    shareProbeSeq,
    remoteConflict,
    setEditorActive,
    setInteractionLocked,
    resolveConflictLoadRemote,
    resolveConflictKeepLocal,
    selectNotebook,
    loadSectionPages,
    loadPageDetail,
    jumpToPage,
    updateActivePageDraft,
    flushPendingSave,
    createNotebook,
    updateNotebook,
    deleteNotebook,
    createSection,
    updateSection,
    deleteSection,
    reorderSections,
    createPage,
    togglePinPage,
    movePage,
    movePageToSection,
    softDeletePage,
    restorePage,
    permanentDeletePage,
    emptyTrash,
    reorderPages,
    reloadAll,
  };
}

export type WorkspaceController = ReturnType<typeof useWorkspace>;
