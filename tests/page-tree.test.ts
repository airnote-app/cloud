import { describe, expect, it } from 'vitest';
import type { PageSummary } from '@shared/types';
import {
  buildPageTreeState,
  computeReorderedPageIdsForDrop,
  computeReorderedPageIdsForStep,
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

  it('places dropped page after hidden children when dropping after a collapsed parent', () => {
    const nextIds = computeReorderedPageIdsForDrop(
      samplePages,
      'p3',
      'p1',
      'after',
      new Set(),
    );
    expect(nextIds).toEqual(['p1', 'c1a', 'c1b', 'p3', 'p2', 'c2a']);
  });

  it('moves a parent together with its children on drop', () => {
    const nextIds = computeReorderedPageIdsForDrop(
      samplePages,
      'p1',
      'p2',
      'after',
      new Set(),
    );
    expect(nextIds).toEqual(['p2', 'c2a', 'p1', 'c1a', 'c1b', 'p3']);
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
