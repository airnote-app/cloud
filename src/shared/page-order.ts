export interface PageOrderNode {
  id: string;
  parentPageId: string | null;
}

/**
 * Returns page ids in display order: every top-level page is followed directly by its
 * subpages. Relative order among top-level pages and among siblings follows the input.
 * A page whose parent is missing from `nodes` (trashed, other section) counts as top-level.
 */
export function groupPageOrder(nodes: readonly PageOrderNode[]): string[] {
  const ids = new Set(nodes.map((n) => n.id));
  const isNested = (n: PageOrderNode) =>
    n.parentPageId !== null && n.parentPageId !== n.id && ids.has(n.parentPageId);

  const childrenByParent = new Map<string, string[]>();
  for (const n of nodes) {
    if (!isNested(n)) continue;
    const list = childrenByParent.get(n.parentPageId!) ?? [];
    list.push(n.id);
    childrenByParent.set(n.parentPageId!, list);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  const emit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const childId of childrenByParent.get(id) ?? []) emit(childId);
  };

  for (const n of nodes) {
    if (!isNested(n)) emit(n.id);
  }
  // Pages caught in a parent cycle are never reached from a top-level page; keep them visible
  for (const n of nodes) emit(n.id);
  return out;
}
