import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  GEM_COLORS,
  NOTEBOOK_ICONS,
  type NotebookItem,
  type PageSummary,
  type SectionItem,
} from '@shared/types';

interface NotebookDialogProps {
  mode: 'create' | 'edit';
  initial?: NotebookItem;
  defaultColor: string;
  onClose: () => void;
  onSubmit: (data: { name: string; icon: string; color: string }) => Promise<void>;
  onDelete?: () => Promise<void>;
}

export function NotebookDialog({
  mode,
  initial,
  defaultColor,
  onClose,
  onSubmit,
  onDelete,
}: NotebookDialogProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const [name, setName] = useState(initial?.name ?? '');
  const [icon, setIcon] = useState(initial?.icon ?? '💎');
  const [color, setColor] = useState(initial?.color ?? defaultColor);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit({ name: name.trim(), icon, color });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.45)', backdropFilter: 'blur(8px)' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="crystal-card w-full max-w-md rounded-3xl p-6 space-y-4 animate-crystal"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-extrabold">
            {mode === 'create' ? t('workspace:notebook.add') : t('workspace:notebook.edit')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer"
            style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t('workspace:notebook.nameLabel')}
            </label>
            <input
              type="text"
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('workspace:notebook.namePlaceholder')}
              className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t('workspace:notebook.iconLabel')}
            </label>
            <div className="grid grid-cols-5 gap-2">
              {NOTEBOOK_ICONS.map((ic) => (
                <button
                  key={ic}
                  type="button"
                  onClick={() => setIcon(ic)}
                  className="h-10 rounded-xl text-lg flex items-center justify-center cursor-pointer transition-transform active:scale-95"
                  style={{
                    background: icon === ic ? 'var(--brand-soft)' : 'var(--glass-subtle)',
                    border: icon === ic ? '1.5px solid var(--brand)' : '1px solid var(--border-soft)',
                  }}
                >
                  {ic}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t('workspace:notebook.colorLabel')}
            </label>
            <div className="flex flex-wrap gap-2.5">
              {GEM_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={t('workspace:notebook.colorAria', { color: c })}
                  className="w-8 h-8 rounded-full gem-facet cursor-pointer transition-transform"
                  style={{
                    ['--gem-color' as string]: c,
                    transform: color === c ? 'scale(1.18)' : 'scale(1)',
                    outline: color === c ? '2px solid var(--text-primary)' : 'none',
                    outlineOffset: 2,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            {mode === 'edit' && onDelete ? (
              confirmDelete ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onDelete();
                    onClose();
                  }}
                  className="px-3.5 py-2 rounded-2xl text-xs font-bold text-white bg-rose-500 cursor-pointer"
                >
                  {t('workspace:notebook.confirmDelete')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="px-3.5 py-2 rounded-2xl text-xs font-semibold text-rose-500 cursor-pointer"
                  style={{ background: 'rgba(244, 63, 94, 0.10)' }}
                >
                  {t('workspace:notebook.delete')}
                </button>
              )
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-2xl text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
              >
                {t('common:actions.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || !name.trim()}
                className="btn-crystal px-5 py-2 rounded-2xl text-xs font-bold cursor-pointer"
              >
                {busy
                  ? t('common:actions.saving')
                  : mode === 'create'
                    ? t('workspace:notebook.add')
                    : t('workspace:notebook.saveChanges')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

interface SectionDialogProps {
  mode: 'create' | 'edit';
  notebookName: string;
  initial?: SectionItem;
  defaultColor: string;
  onClose: () => void;
  onSubmit: (data: { name: string; color: string }) => Promise<void>;
  onDelete?: () => Promise<void>;
}

export function SectionDialog({
  mode,
  notebookName,
  initial,
  defaultColor,
  onClose,
  onSubmit,
  onDelete,
}: SectionDialogProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState(initial?.color ?? defaultColor);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit({ name: name.trim(), color });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.45)', backdropFilter: 'blur(8px)' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="crystal-card w-full max-w-md rounded-3xl p-6 space-y-4 animate-crystal"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-extrabold">
              {mode === 'create' ? t('workspace:section.add') : t('workspace:section.edit')}
            </h3>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('workspace:section.parentNotebook', { name: notebookName })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer"
            style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t('workspace:section.nameLabel')}
            </label>
            <input
              type="text"
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('workspace:section.namePlaceholder')}
              className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t('workspace:section.colorLabel')}
            </label>
            <div className="flex flex-wrap gap-2.5">
              {GEM_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={t('workspace:notebook.colorAria', { color: c })}
                  className="w-8 h-8 rounded-full gem-facet cursor-pointer transition-transform"
                  style={{
                    ['--gem-color' as string]: c,
                    transform: color === c ? 'scale(1.18)' : 'scale(1)',
                    outline: color === c ? '2px solid var(--text-primary)' : 'none',
                    outlineOffset: 2,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            {mode === 'edit' && onDelete ? (
              confirmDelete ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onDelete();
                    onClose();
                  }}
                  className="px-3.5 py-2 rounded-2xl text-xs font-bold text-white bg-rose-500 cursor-pointer"
                >
                  {t('workspace:section.confirmDelete')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="px-3.5 py-2 rounded-2xl text-xs font-semibold text-rose-500 cursor-pointer"
                  style={{ background: 'rgba(244, 63, 94, 0.10)' }}
                >
                  {t('workspace:section.delete')}
                </button>
              )
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-2xl text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
              >
                {t('common:actions.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || !name.trim()}
                className="btn-crystal px-5 py-2 rounded-2xl text-xs font-bold cursor-pointer"
              >
                {busy
                  ? t('common:actions.saving')
                  : mode === 'create'
                    ? t('workspace:section.add')
                    : t('workspace:notebook.saveChanges')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface MovePageTarget {
  sectionId: string;
  parentPageId: string | null;
}

interface MovePageModalProps {
  page: PageSummary;
  /** Number of subpages that move along when the page becomes a subpage */
  childCount: number;
  notebooks: NotebookItem[];
  allSections: SectionItem[];
  /** Open directly on the position step of this section */
  initialSectionId?: string;
  loadSectionPages: (sectionId: string) => Promise<PageSummary[]>;
  onClose: () => void;
  onMove: (target: MovePageTarget) => Promise<unknown>;
}

export function MovePageModal({
  page,
  childCount,
  notebooks,
  allSections,
  initialSectionId,
  loadSectionPages,
  onClose,
  onMove,
}: MovePageModalProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const [busy, setBusy] = useState(false);
  const [sectionId, setSectionId] = useState<string | null>(initialSectionId ?? null);
  const [sectionPages, setSectionPages] = useState<PageSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!sectionId) return;
    let cancelled = false;
    setSectionPages(null);
    setLoadFailed(false);
    loadSectionPages(sectionId).then(
      (pages) => {
        if (!cancelled) setSectionPages(pages);
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sectionId, loadSectionPages]);

  const selectedSection = sectionId ? allSections.find((s) => s.id === sectionId) : undefined;
  const inCurrentSection = sectionId === page.sectionId;
  const pageIds = new Set((sectionPages ?? []).map((p) => p.id));
  const isTopLevel = (p: PageSummary) => !p.parentPageId || !pageIds.has(p.parentPageId);
  const pageIsTopLevel = !inCurrentSection || isTopLevel(page);
  const parentCandidates = (sectionPages ?? []).filter((p) => p.id !== page.id && isTopLevel(p));

  const submit = async (parentPageId: string | null) => {
    if (!sectionId || busy) return;
    setBusy(true);
    await onMove({ sectionId, parentPageId });
    onClose();
  };

  const optionStyle = (isCurrent: boolean) => ({
    background: isCurrent ? 'var(--brand-soft)' : 'var(--glass-subtle)',
    border: isCurrent ? '1px solid var(--brand)' : '1px solid var(--border-soft)',
  });

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.45)', backdropFilter: 'blur(8px)' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="crystal-card w-full max-w-md max-h-[80dvh] flex flex-col rounded-3xl overflow-hidden animate-crystal"
      >
        <div
          className="px-5 py-4 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <div className="min-w-0 pr-2">
            <h3 className="text-sm font-extrabold">{t('page.moveTitle')}</h3>
            <p className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {page.title || t('page.untitled')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common:actions.close')}
            className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer shrink-0"
            style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
          >
            ✕
          </button>
        </div>

        {!sectionId ? (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <p className="px-1 text-[11px] font-bold" style={{ color: 'var(--text-muted)' }}>
              {t('page.moveChooseSection')}
            </p>
            {notebooks.map((nb) => {
              const nbSecs = allSections.filter((s) => s.notebookId === nb.id);
              if (nbSecs.length === 0) return null;
              return (
                <div key={nb.id} className="space-y-1.5">
                  <div className="px-1 text-[11px] font-bold flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                    <span>{nb.icon}</span>
                    <span>{nb.name}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {nbSecs.map((sec) => {
                      const isCurrent = sec.id === page.sectionId;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          disabled={busy}
                          onClick={() => setSectionId(sec.id)}
                          className="p-3 rounded-2xl text-left cursor-pointer transition-all disabled:opacity-50"
                          style={optionStyle(isCurrent)}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-full gem-facet shrink-0"
                              style={{ ['--gem-color' as string]: sec.color }}
                            />
                            <span className="text-xs font-bold truncate">{sec.name}</span>
                          </div>
                          <div className="text-[10px] mt-1 font-mono-num" style={{ color: 'var(--text-muted)' }}>
                            {isCurrent ? t('page.currentSection') : t('page.pageCount', { count: sec.pageCount })}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="px-1 text-[11px] font-bold truncate" style={{ color: 'var(--text-muted)' }}>
                {t('page.moveChoosePosition', { sectionName: selectedSection?.name ?? '' })}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => setSectionId(null)}
                className="shrink-0 min-h-9 px-2.5 rounded-xl text-[11px] font-bold cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
              >
                {t('page.moveBackToSections')}
              </button>
            </div>

            {loadFailed ? (
              <p className="px-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('workspace:errors.loadPage')}
              </p>
            ) : !sectionPages ? (
              <p className="px-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('common:actions.loading')}
              </p>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy || (inCurrentSection && pageIsTopLevel)}
                  onClick={() => void submit(null)}
                  className="w-full p-3 rounded-2xl text-left cursor-pointer transition-all disabled:cursor-default"
                  style={optionStyle(inCurrentSection && pageIsTopLevel)}
                >
                  <div className="text-xs font-bold">{t('page.moveAsTopLevel')}</div>
                  {inCurrentSection && pageIsTopLevel && (
                    <div className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                      {t('page.moveCurrentPosition')}
                    </div>
                  )}
                </button>

                <div className="space-y-1.5">
                  <div className="px-1 text-[11px] font-bold" style={{ color: 'var(--text-muted)' }}>
                    {t('page.moveAsSubpageHeader')}
                  </div>
                  {childCount > 0 && parentCandidates.length > 0 && (
                    <p className="px-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {t('page.moveChildrenHint', { count: childCount })}
                    </p>
                  )}
                  {parentCandidates.length === 0 ? (
                    <p className="px-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {t('page.moveNoParentCandidates')}
                    </p>
                  ) : (
                    parentCandidates.map((candidate) => {
                      const isCurrent = inCurrentSection && page.parentPageId === candidate.id;
                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          disabled={busy || isCurrent}
                          onClick={() => void submit(candidate.id)}
                          className="w-full p-3 rounded-2xl text-left cursor-pointer transition-all disabled:cursor-default"
                          style={optionStyle(isCurrent)}
                        >
                          <div className="text-xs font-bold truncate">
                            {candidate.title || t('page.untitled')}
                          </div>
                          {isCurrent && (
                            <div className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                              {t('page.moveCurrentPosition')}
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
