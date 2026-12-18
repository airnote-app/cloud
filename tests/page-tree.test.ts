import { describe, expect, it } from 'vitest';
import type { PageSummary } from '@shared/types';
import {
  buildPageTreeState,
  computePageDrop,
  computePageDropAtEnd,
  computeReorderedPageIdsForStep,
  getPageDropZone,
  type PageDropPlan,
} from '@client/utils/pageTree';

function makePage(
  id: string,
  overrides: Partial<PageSummary> = {},
): PageSummary {
  return {
    id,
    sectionId: 'sec-1',
    notebookId: 'nb-1',
    parentPageId: null,
    title: id,
    preview: '',
    isPinned: false,
    isDeleted: false,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('pageTree collapse/expand & reorder logic', () => {
  const samplePages: PageSummary[] = [
    makePage('p1', { title: 'Gmail', preview: '主账号' }),
    makePage('c1a', { parentPageId: 'p1', title: 'sumi@gmail.com', preview: '子账号 A' }),
    makePage('c1b', { parentPageId: 'p1', title: '陈奕辰', preview: 'Ethan Tan' }),
    makePage('p2', { title: '工作笔记', preview: '待办' }),
    makePage('c2a', { parentPageId: 'p2', title: '周报', preview: '周五总结' }),
    makePage('p3', { title: '独立页面', preview: '无子页' }),
  ];

  it('hides subpages by default and counts direct children per parent', () => {
    const { childCountByParent, visiblePages } = buildPageTreeState(samplePages, new Set());
    expect(childCountByParent.get('p1')).toBe(2);
    expect(childCountByParent.get('p2')).toBe(1);
    expect(childCountByParent.get('p3')).toBeUndefined();
    expect(visiblePages.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('shows subpages only for expanded parents', () => {
    const { visiblePages } = buildPageTreeState(samplePages, new Set(['p1']));
    expect(visiblePages.map((p) => p.id)).toEqual(['p1', 'c1a', 'c1b', 'p2', 'p3']);
  });

  it('always shows matching subpages when filtering even if parent is collapsed', () => {
    const { visiblePages } = buildPageTreeState(samplePages, new Set(), 'ethan');
    expect(visiblePages.map((p) => p.id)).toEqual(['c1b']);
  });

  it('keeps orphan subpages visible if their parent is missing from the section', () => {
    const pagesWithOrphan = [
      makePage('p1'),
      makePage('orphan', { parentPageId: 'deleted-parent' }),
    ];
    const { childCountByParent, visiblePages } = buildPageTreeState(pagesWithOrphan, new Set());
    expect(childCountByParent.size).toBe(0);
    expect(visiblePages.map((p) => p.id)).toEqual(['p1', 'orphan']);
  });

  /** Readable outline of a drop result: "p1" top level, "p1/c1a" subpage */
  function outlineOf(plan: PageDropPlan | null): string[] | null {
    if (!plan) return null;
    const pages =
      plan.kind === 'move'
        ? plan.pages
        : plan.orderedIds.map((id) => samplePages.find((p) => p.id === id)!);
    return pages.map((p) => (p.parentPageId ? `${p.parentPageId}/${p.id}` : p.id));
  }

  it('maps the pointer position to before / inside / after zones', () => {
    expect(getPageDropZone(5, 60)).toBe('before');
    expect(getPageDropZone(30, 60)).toBe('inside');
    expect(getPageDropZone(50, 60)).toBe('after');
  });

  it('places a page after hidden children when dropping below a collapsed parent', () => {
    const plan = computePageDrop(samplePages, 'p3', 'p1', 'after', new Set());
    expect(plan?.kind).toBe('reorder');
    expect(outlineOf(plan)).toEqual(['p1', 'p1/c1a', 'p1/c1b', 'p3', 'p2', 'p2/c2a']);
  });

  it('moves a parent together with its subpages when reordering', () => {
    const plan = computePageDrop(samplePages, 'p1', 'p2', 'after', new Set());
    expect(plan?.kind).toBe('reorder');
    expect(outlineOf(plan)).toEqual(['p2', 'p2/c2a', 'p1', 'p1/c1a', 'p1/c1b', 'p3']);
  });

  it('nests a page when dropped onto the middle of a top-level row', () => {
    const plan = computePageDrop(samplePages, 'p3', 'p2', 'inside', new Set());
    expect(plan).toMatchObject({ kind: 'move', target: { parentPageId: 'p2' } });
    expect(outlineOf(plan)).toEqual(['p1', 'p1/c1a', 'p1/c1b', 'p2', 'p2/c2a', 'p2/p3']);
  });

  it('brings subpages along when a parent is nested under another page', () => {
    const plan = computePageDrop(samplePages, 'p1', 'p3', 'inside', new Set());
    expect(plan).toMatchObject({ kind: 'move', target: { parentPageId: 'p3' } });
    expect(outlineOf(plan)).toEqual(['p2', 'p2/c2a', 'p3', 'p3/p1', 'p3/c1a', 'p3/c1b']);
  });

  it('turns a drop onto a subpage into a sibling placement under the same parent', () => {
    const onto = computePageDrop(samplePages, 'p3', 'c1a', 'inside', new Set(['p1']));
    expect(onto).toMatchObject({ kind: 'move', target: { parentPageId: 'p1', afterId: 'c1a' } });
    expect(outlineOf(onto)).toEqual(['p1', 'p1/c1a', 'p1/p3', 'p1/c1b', 'p2', 'p2/c2a']);

    const above = computePageDrop(samplePages, 'p3', 'c1a', 'before', new Set(['p1']));
    expect(above).toMatchObject({ kind: 'move', target: { parentPageId: 'p1', beforeId: 'c1a' } });
  });

  it('makes the slot right below an expanded parent its first subpage', () => {
    const plan = computePageDrop(samplePages, 'p3', 'p1', 'after', new Set(['p1']));
    expect(plan).toMatchObject({ kind: 'move', target: { parentPageId: 'p1', afterId: 'p1' } });
    expect(outlineOf(plan)).toEqual(['p1', 'p1/p3', 'p1/c1a', 'p1/c1b', 'p2', 'p2/c2a']);
  });

  it('re-parents a subpage dragged into another group, and promotes one dragged between groups', () => {
    const intoOther = computePageDrop(samplePages, 'c1a', 'c2a', 'after', new Set(['p1', 'p2']));
    expect(intoOther).toMatchObject({ kind: 'move', target: { parentPageId: 'p2', afterId: 'c2a' } });
    expect(outlineOf(intoOther)).toEqual(['p1', 'p1/c1b', 'p2', 'p2/c2a', 'p2/c1a', 'p3']);

    const promoted = computePageDrop(samplePages, 'c1a', 'p3', 'before', new Set(['p1', 'p2']));
    expect(promoted).toMatchObject({ kind: 'move', target: { parentPageId: null, beforeId: 'p3' } });
    expect(outlineOf(promoted)).toEqual(['p1', 'p1/c1b', 'p2', 'p2/c2a', 'c1a', 'p3']);
  });

  it('reorders subpages within their own parent without a move', () => {
    const plan = computePageDrop(samplePages, 'c1b', 'c1a', 'before', new Set(['p1']));
    expect(plan?.kind).toBe('reorder');
    expect(outlineOf(plan)).toEqual(['p1', 'p1/c1b', 'p1/c1a', 'p2', 'p2/c2a', 'p3']);
  });

  it('promotes a subpage dropped below the end of the list, even from the last group', () => {
    const lastGroup = [...samplePages, makePage('c3a', { parentPageId: 'p3' })];
    const plan = computePageDropAtEnd(lastGroup, 'c3a');
    expect(plan).toMatchObject({ kind: 'move', target: { parentPageId: null, afterId: 'p3' } });
    expect(plan?.kind === 'move' && plan.pages.map((p) => p.id)).toEqual([
      'p1', 'c1a', 'c1b', 'p2', 'c2a', 'p3', 'c3a',
    ]);
    expect(plan?.kind === 'move' && plan.pages.at(-1)?.parentPageId).toBeNull();

    expect(computePageDropAtEnd(samplePages, 'c1a')).toMatchObject({
      kind: 'move',
      target: { parentPageId: null, afterId: 'p3' },
    });
    expect(computePageDropAtEnd(samplePages, 'p1')?.kind).toBe('reorder');
    // Already the last top-level page: nothing to do
    expect(computePageDropAtEnd(samplePages, 'p3')).toBeNull();
  });

  it('ignores drops onto itself, onto its own subpages, and drops that change nothing', () => {
    expect(computePageDrop(samplePages, 'p1', 'p1', 'inside', new Set())).toBeNull();
    expect(computePageDrop(samplePages, 'p1', 'c1a', 'inside', new Set(['p1']))).toBeNull();
    expect(computePageDrop(samplePages, 'p1', 'c1b', 'after', new Set(['p1']))).toBeNull();
    expect(computePageDrop(samplePages, 'c1a', 'c1b', 'before', new Set(['p1']))).toBeNull();
    expect(computePageDrop(samplePages, 'c1a', 'p1', 'inside', new Set(['p1']))).not.toBeNull();
    expect(computePageDrop(samplePages, 'p2', 'p1', 'after', new Set())).toBeNull();
  });

  it('steps a collapsed parent down past the next parent block without breaking grouping', () => {
    const nextIds = computeReorderedPageIdsForStep(samplePages, 'p1', 1);
    expect(nextIds).toEqual(['p2', 'c2a', 'p1', 'c1a', 'c1b', 'p3']);
    expect(computeReorderedPageIdsForStep(samplePages, 'p1', -1)).toBeNull();
  });

  it('steps a child page only among its own siblings', () => {
    expect(computeReorderedPageIdsForStep(samplePages, 'c1a', -1)).toBeNull();
    expect(computeReorderedPageIdsForStep(samplePages, 'c1a', 1)).toEqual([
      'p1',
      'c1b',
      'c1a',
      'p2',
      'c2a',
      'p3',
    ]);
    expect(computeReorderedPageIdsForStep(samplePages, 'c1b', 1)).toBeNull();
  });
});
