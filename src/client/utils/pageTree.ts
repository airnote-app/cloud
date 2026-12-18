import { groupPageOrder } from '@shared/page-order';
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

/** True when the page sits under a parent that is present in the same list */
export function isNestedPage(page: PageSummary, pageIds: ReadonlySet<string>): boolean {
  return Boolean(page.parentPageId && page.parentPageId !== page.id && pageIds.has(page.parentPageId));
}

export interface PageNestingInfo {
  pageIds: Set<string>;
  topLevelCount: number;
}

export function buildPageNestingInfo(pages: readonly PageSummary[]): PageNestingInfo {
  const pageIds = new Set(pages.map((p) => p.id));
  let topLevelCount = 0;
  for (const p of pages) {
    if (!isNestedPage(p, pageIds)) topLevelCount += 1;
  }
  return { pageIds, topLevelCount };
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

/** Where a dragged page is released on a row: upper quarter, middle half, lower quarter */
export type PageDropZone = 'before' | 'inside' | 'after';

export function getPageDropZone(offsetY: number, rowHeight: number): PageDropZone {
  if (offsetY < rowHeight * 0.25) return 'before';
  if (offsetY > rowHeight * 0.75) return 'after';
  return 'inside';
}

export interface PageMoveAnchor {
  parentPageId: string | null;
  beforeId?: string;
  afterId?: string;
}

export type PageDropPlan =
  /** Same parent, new position only */
  | { kind: 'reorder'; orderedIds: string[]; parentPageId: string | null }
  /** Parent changes; `pages` is the expected list afterwards, for an optimistic update */
  | { kind: 'move'; target: PageMoveAnchor; pages: PageSummary[] };

/**
 * Turns a drop into a reorder or a parent change, with the same rules as the server:
 * two levels only, a top-level page brings its subpages along, and a page can never land
 * among its own subpages. Returns null when the drop is not allowed or changes nothing.
 */
export function computePageDrop(
  pages: readonly PageSummary[],
  dragPageId: string,
  targetId: string,
  zone: PageDropZone,
  expandedParentIds: ReadonlySet<string>,
): PageDropPlan | null {
  if (!dragPageId || dragPageId === targetId) return null;
  const pagesById = new Map(pages.map((p) => [p.id, p]));
  const dragged = pagesById.get(dragPageId);
  const target = pagesById.get(targetId);
  if (!dragged || !target) return null;

  const pageIds = new Set(pagesById.keys());
  const parentOf = (p: PageSummary) => (isNestedPage(p, pageIds) ? p.parentPageId : null);
  const draggedParent = parentOf(dragged);
  const targetParent = parentOf(target);
  if (targetParent === dragPageId) return null;

  const hasChildren = pages.some((p) => parentOf(p) === targetId);
  let anchor: PageMoveAnchor;
  if (zone === 'before') {
    anchor = { parentPageId: targetParent, beforeId: targetId };
  } else if (targetParent) {
    // Below or onto a subpage: become its next sibling
    anchor = { parentPageId: targetParent, afterId: targetId };
  } else if (zone === 'inside') {
    anchor = { parentPageId: targetId };
  } else if (hasChildren && expandedParentIds.has(targetId)) {
    // Right below an expanded parent is the slot above its first subpage
    anchor = { parentPageId: targetId, afterId: targetId };
  } else {
    anchor = { parentPageId: null, afterId: targetId };
  }

  const order = groupPageOrder(pages);
  const movingIds = draggedParent
    ? [dragPageId]
    : [dragPageId, ...order.filter((id) => parentOf(pagesById.get(id)!) === dragPageId)];
  const remaining = order.filter((id) => !movingIds.includes(id));
  const groupEnd = (topId: string) => {
    let end = remaining.indexOf(topId) + 1;
    while (end < remaining.length && parentOf(pagesById.get(remaining[end])!) === topId) end += 1;
    return end;
  };

  let insertAt: number;
  if (anchor.beforeId) {
    insertAt = remaining.indexOf(anchor.beforeId);
  } else if (anchor.afterId) {
    insertAt =
      anchor.parentPageId === null
        ? groupEnd(anchor.afterId)
        : remaining.indexOf(anchor.afterId) + 1;
  } else {
    insertAt = groupEnd(anchor.parentPageId!);
  }
  remaining.splice(insertAt, 0, ...movingIds);

  const nextParent = new Map<string, string | null>();
  nextParent.set(dragPageId, anchor.parentPageId);
  for (const id of movingIds.slice(1)) nextParent.set(id, anchor.parentPageId ?? dragPageId);
  const nextPages = remaining.map((id) => {
    const page = pagesById.get(id)!;
    return nextParent.has(id) ? { ...page, parentPageId: nextParent.get(id)! } : page;
  });
  const orderedIds = groupPageOrder(nextPages);

  if (anchor.parentPageId === draggedParent) {
    if (orderedIds.every((id, idx) => id === order[idx])) return null;
    return { kind: 'reorder', orderedIds, parentPageId: draggedParent };
  }
  const nextById = new Map(nextPages.map((p) => [p.id, p]));
  return { kind: 'move', target: anchor, pages: orderedIds.map((id) => nextById.get(id)!) };
}

/**
 * Drop in the empty space below the list: the page becomes (or stays) top-level and goes
 * to the very end. This is the only way to promote the last subpage of the last group by drag.
 */
export function computePageDropAtEnd(
  pages: readonly PageSummary[],
  dragPageId: string,
): PageDropPlan | null {
  const pagesById = new Map(pages.map((p) => [p.id, p]));
  const pageIds = new Set(pagesById.keys());
  const order = groupPageOrder(pages);
  const lastTopId = [...order].reverse().find((id) => !isNestedPage(pagesById.get(id)!, pageIds));
  if (!lastTopId || lastTopId === dragPageId) return null;
  // Below a collapsed last group means top level after all of it
  return computePageDrop(pages, dragPageId, lastTopId, 'after', new Set());
}

export type PageDropIndicator =
  | { kind: 'inside' }
  | { kind: 'line'; edge: 'top' | 'bottom'; indented: boolean };

/** What to draw on the hovered row: a highlight when nesting into it, else a line (indented for a subpage) */
export function getPageDropIndicator(
  plan: PageDropPlan | null,
  zone: PageDropZone,
  targetId: string,
): PageDropIndicator | null {
  if (!plan) return null;
  const parentPageId = plan.kind === 'move' ? plan.target.parentPageId : plan.parentPageId;
  if (zone === 'inside' && parentPageId === targetId) return { kind: 'inside' };
  return { kind: 'line', edge: zone === 'before' ? 'top' : 'bottom', indented: parentPageId !== null };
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
