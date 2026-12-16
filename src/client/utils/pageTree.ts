import type { PageSummary } from '@shared/types';

export const EXPANDED_PARENTS_STORAGE_KEY = 'airnote-expanded-parents';

export function loadExpandedParentIds(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(EXPANDED_PARENTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function saveExpandedParentIds(ids: ReadonlySet<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(EXPANDED_PARENTS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota or restricted-environment errors
  }
}

export interface PageTreeState {
  childCountByParent: Map<string, number>;
  visiblePages: PageSummary[];
}

export function buildPageTreeState(
  pages: readonly PageSummary[],
  expandedParentIds: ReadonlySet<string>,
  filterText = '',
): PageTreeState {
  const pageIds = new Set(pages.map((p) => p.id));
  const childCountByParent = new Map<string, number>();

  for (const page of pages) {
    if (page.parentPageId && pageIds.has(page.parentPageId)) {
      childCountByParent.set(page.parentPageId, (childCountByParent.get(page.parentPageId) ?? 0) + 1);
    }
  }

  const normalizedFilter = filterText.trim().toLowerCase();
  if (normalizedFilter) {
    return {
      childCountByParent,
      visiblePages: pages.filter(
        (p) =>
          p.title.toLowerCase().includes(normalizedFilter) ||
          p.preview.toLowerCase().includes(normalizedFilter),
      ),
    };
  }

  const visiblePages = pages.filter((p) => {
    if (!p.parentPageId || !pageIds.has(p.parentPageId)) {
      return true;
    }
    return expandedParentIds.has(p.parentPageId);
  });

  return { childCountByParent, visiblePages };
}

export function computeReorderedPageIdsForDrop(
  pages: readonly PageSummary[],
  dragPageId: string,
  targetId: string,
  pos: 'before' | 'after',
  expandedParentIds: ReadonlySet<string>,
): string[] | null {
  if (!dragPageId || dragPageId === targetId) return null;

  const pagesById = new Map(pages.map((p) => [p.id, p]));
  const draggedPage = pagesById.get(dragPageId);
  if (!draggedPage) return null;

  // If dragging a top-level parent page, move its direct child subpages along with it
  const movingIds = !draggedPage.parentPageId
    ? [dragPageId, ...pages.filter((p) => p.parentPageId === dragPageId).map((p) => p.id)]
    : [dragPageId];

  if (movingIds.includes(targetId)) return null;

  const remainingIds = pages.map((p) => p.id).filter((id) => !movingIds.includes(id));
  const targetIdx = remainingIds.indexOf(targetId);
  if (targetIdx === -1) return null;

  let insertIdx = pos === 'before' ? targetIdx : targetIdx + 1;

  // When dropping after a collapsed parent, place after its hidden children so they stay grouped
  if (pos === 'after' && !expandedParentIds.has(targetId)) {
    while (
      insertIdx < remainingIds.length &&
      pagesById.get(remainingIds[insertIdx])?.parentPageId === targetId
    ) {
      insertIdx += 1;
    }
  }

  remainingIds.splice(insertIdx, 0, ...movingIds);
  return remainingIds;
}

export function computeReorderedPageIdsForStep(
  pages: readonly PageSummary[],
  pageId: string,
  delta: -1 | 1,
): string[] | null {
  const pagesById = new Map(pages.map((p) => [p.id, p]));
  const page = pagesById.get(pageId);
  if (!page) return null;

  const hasExistingParent = Boolean(page.parentPageId && pagesById.has(page.parentPageId));

  if (hasExistingParent) {
    const siblings = pages.filter((p) => p.parentPageId === page.parentPageId);
    const siblingIdx = siblings.findIndex((p) => p.id === pageId);
    const neighbor = siblings[siblingIdx + delta];
    if (!neighbor) return null;

    const ids = pages.map((p) => p.id);
    const fromIdx = ids.indexOf(pageId);
    const toIdx = ids.indexOf(neighbor.id);
    if (fromIdx === -1 || toIdx === -1) return null;
    [ids[fromIdx], ids[toIdx]] = [ids[toIdx], ids[fromIdx]];
    return ids;
  }

  const topLevelPeers = pages.filter((p) => !p.parentPageId || !pagesById.has(p.parentPageId));
  const peerIdx = topLevelPeers.findIndex((p) => p.id === pageId);
  const neighbor = topLevelPeers[peerIdx + delta];
  if (!neighbor) return null;

  const movingIds = [
    pageId,
    ...pages.filter((p) => p.parentPageId === pageId).map((p) => p.id),
  ];
  const remainingIds = pages.map((p) => p.id).filter((id) => !movingIds.includes(id));
  const neighborIdx = remainingIds.indexOf(neighbor.id);
  if (neighborIdx === -1) return null;

  let insertIdx = delta === -1 ? neighborIdx : neighborIdx + 1;
  if (delta === 1) {
    while (
      insertIdx < remainingIds.length &&
      pagesById.get(remainingIds[insertIdx])?.parentPageId === neighbor.id
    ) {
      insertIdx += 1;
    }
  }

  remainingIds.splice(insertIdx, 0, ...movingIds);
  return remainingIds;
}
