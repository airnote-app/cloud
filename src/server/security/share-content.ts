interface TipTapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface TipTapNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: TipTapMark[];
  content?: TipTapNode[];
}

const ATTACHMENT_PATH_RE = /^\/api\/attachments\/([^/?#]+)(?:\/[^?#]*)?$/i;
const EMPTY_SAFE_DOC_JSON = '{"type":"doc","content":[]}';
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const ALLOWED_CONTAINER_NODES = new Set([
  'doc',
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'blockquote',
  'codeBlock',
  'callout',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
]);

const ALLOWED_LEAF_NODES = new Set(['text', 'hardBreak', 'horizontalRule', 'image']);
const ALLOWED_MARKS = new Set(['bold', 'italic', 'underline', 'strike', 'code', 'highlight', 'link']);

export function extractAttachmentIdFromUrl(
  rawUrl: string,
  trustedOrigin?: string,
): { id: string; search: string; hash: string } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let pathname = '';
  let search = '';
  let hash = '';

  if (trimmed.startsWith('//')) {
    if (!trustedOrigin) return null;
    try {
      const parsed = new URL(trimmed, trustedOrigin);
      if (parsed.origin !== trustedOrigin) return null;
      pathname = parsed.pathname;
      search = parsed.search;
      hash = parsed.hash;
    } catch {
      return null;
    }
  } else if (SCHEME_PREFIX_RE.test(trimmed)) {
    if (!trustedOrigin) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== trustedOrigin) return null;
      pathname = parsed.pathname;
      search = parsed.search;
      hash = parsed.hash;
    } catch {
      return null;
    }
  } else {
    const base = trustedOrigin || 'https://airnote.invalid';
    try {
      const parsed = new URL(trimmed, base);
      if (parsed.origin !== base) return null;
      pathname = parsed.pathname;
      search = parsed.search;
      hash = parsed.hash;
    } catch {
      return null;
    }
  }

  const match = ATTACHMENT_PATH_RE.exec(pathname);
  if (!match) return null;
  try {
    return {
      id: decodeURIComponent(match[1]),
      search,
      hash,
    };
  } catch {
    return null;
  }
}

function buildShareMediaUrl(
  shareId: string,
  attachmentId: string,
  search = '',
  hash = '',
): string {
  const base = `/api/shares/media/${encodeURIComponent(shareId)}/${encodeURIComponent(attachmentId)}`;
  return `${base}${search}${hash}`;
}

function sanitizeMarks(
  rawMarks: unknown,
  shareId: string,
  allowedAttachmentIds: Set<string>,
  allowAttachmentLinks: boolean,
  trustedOrigin?: string,
): TipTapMark[] | undefined {
  if (!Array.isArray(rawMarks)) return undefined;
  const out: TipTapMark[] = [];

  for (const raw of rawMarks) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.type !== 'string' || !ALLOWED_MARKS.has(rec.type)) continue;

    if (rec.type === 'link') {
      const attrs = rec.attrs && typeof rec.attrs === 'object' ? (rec.attrs as Record<string, unknown>) : null;
      const href = attrs && typeof attrs.href === 'string' ? attrs.href.trim() : '';
      if (!href) continue;

      const extracted = extractAttachmentIdFromUrl(href, trustedOrigin);
      if (extracted) {
        if (!allowAttachmentLinks || !allowedAttachmentIds.has(extracted.id)) {
          continue;
        }
        out.push({
          type: 'link',
          attrs: {
            href: buildShareMediaUrl(shareId, extracted.id, extracted.search, extracted.hash),
            target: '_blank',
            rel: 'noopener noreferrer nofollow',
          },
        });
      } else {
        out.push({
          type: 'link',
          attrs: {
            href,
            target: '_blank',
            rel: 'noopener noreferrer nofollow',
          },
        });
      }
      continue;
    }

    if (rec.type === 'highlight' && rec.attrs && typeof rec.attrs === 'object') {
      const color = (rec.attrs as Record<string, unknown>).color;
      if (typeof color === 'string') {
        out.push({ type: 'highlight', attrs: { color } });
        continue;
      }
    }

    out.push({ type: rec.type });
  }

  return out.length > 0 ? out : undefined;
}

function sanitizeAttrs(type: string, rawAttrs: unknown): Record<string, unknown> | undefined {
  if (!rawAttrs || typeof rawAttrs !== 'object') return undefined;
  const a = rawAttrs as Record<string, unknown>;

  switch (type) {
    case 'heading': {
      const level = a.level;
      return level === 1 || level === 2 || level === 3 ? { level } : { level: 1 };
    }
    case 'orderedList':
      return typeof a.start === 'number' && Number.isFinite(a.start) ? { start: a.start } : undefined;
    case 'taskItem':
      return { checked: Boolean(a.checked) };
    case 'codeBlock':
      return typeof a.language === 'string' ? { language: a.language } : undefined;
    case 'tableHeader':
    case 'tableCell': {
      const out: Record<string, unknown> = {};
      if (typeof a.colspan === 'number' && Number.isFinite(a.colspan)) out.colspan = a.colspan;
      if (typeof a.rowspan === 'number' && Number.isFinite(a.rowspan)) out.rowspan = a.rowspan;
      if (Array.isArray(a.colwidth)) {
        out.colwidth = a.colwidth.filter((n) => typeof n === 'number' && Number.isFinite(n));
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
    default:
      return undefined;
  }
}

function sanitizeNode(
  raw: unknown,
  shareId: string,
  allowedAttachmentIds: Set<string>,
  allowAttachmentLinks: boolean,
  referencedImageIds: Set<string>,
  trustedOrigin?: string,
): TipTapNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.type !== 'string') return null;
  const type = rec.type;

  if (type === 'text') {
    if (typeof rec.text !== 'string') return null;
    const marks = sanitizeMarks(
      rec.marks,
      shareId,
      allowedAttachmentIds,
      allowAttachmentLinks,
      trustedOrigin,
    );
    return {
      type: 'text',
      text: rec.text,
      ...(marks ? { marks } : {}),
    };
  }

  if (type === 'image') {
    const rawAttrs =
      rec.attrs && typeof rec.attrs === 'object' ? (rec.attrs as Record<string, unknown>) : {};
    const rawSrc = typeof rawAttrs.src === 'string' ? rawAttrs.src : '';
    const extracted = extractAttachmentIdFromUrl(rawSrc, trustedOrigin);

    let finalSrc = rawSrc;
    if (extracted) {
      if (allowedAttachmentIds.has(extracted.id)) {
        referencedImageIds.add(extracted.id);
        finalSrc = buildShareMediaUrl(shareId, extracted.id);
      } else {
        finalSrc = '';
      }
    }

    const attrs: Record<string, unknown> = { src: finalSrc };
    if (typeof rawAttrs.alt === 'string') attrs.alt = rawAttrs.alt;
    if (typeof rawAttrs.title === 'string') attrs.title = rawAttrs.title;
    if (typeof rawAttrs.width === 'number' && Number.isFinite(rawAttrs.width)) {
      attrs.width = rawAttrs.width;
    }
    return { type: 'image', attrs };
  }

  if (ALLOWED_LEAF_NODES.has(type)) {
    return { type };
  }

  if (!ALLOWED_CONTAINER_NODES.has(type)) {
    return null;
  }

  const sanitizedAttrs = sanitizeAttrs(type, rec.attrs);
  const sanitizedContent: TipTapNode[] = [];
  if (Array.isArray(rec.content)) {
    for (const child of rec.content) {
      const nextChild = sanitizeNode(
        child,
        shareId,
        allowedAttachmentIds,
        allowAttachmentLinks,
        referencedImageIds,
        trustedOrigin,
      );
      if (nextChild) {
        sanitizedContent.push(nextChild);
      }
    }
  }

  return {
    type,
    ...(sanitizedAttrs ? { attrs: sanitizedAttrs } : {}),
    ...(sanitizedContent.length > 0 || type === 'doc' ? { content: sanitizedContent } : {}),
  };
}

function collectBlockText(node: TipTapNode): string {
  if (typeof node.text === 'string') {
    return node.text;
  }
  if (node.type === 'hardBreak') {
    return '\n';
  }
  if (!Array.isArray(node.content)) {
    return '';
  }
  return node.content.map(collectBlockText).join('');
}

/**
 * 单一真源：将存储正文解析并严格裁剪为合法的 AirNote TipTap 文档树（fail-closed）：
 * - 拒绝非 doc、未知节点类型、叶子节点（如 text）上的非法 content 与未知属性
 * - 仅改写归属于当前 page_id 的同源/相对 `/api/attachments/<id>` 内嵌图片与链接
 * - 同时输出已授权的 inline image attachment ID 集合，确保正文渲染与媒体鉴权使用完全一致的 AST
 */
export function sanitizeSharedTipTapDoc(
  contentJson: string,
  shareId: string,
  allowedAttachmentIds: Set<string>,
  allowAttachmentLinks: boolean,
  trustedOrigin?: string,
): { contentJson: string; contentText: string; referencedImageIds: Set<string> } {
  const referencedImageIds = new Set<string>();
  if (!contentJson) {
    return { contentJson: EMPTY_SAFE_DOC_JSON, contentText: '', referencedImageIds };
  }

  try {
    const parsed = JSON.parse(contentJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || (parsed as Record<string, unknown>).type !== 'doc') {
      return { contentJson: EMPTY_SAFE_DOC_JSON, contentText: '', referencedImageIds };
    }
    const sanitized = sanitizeNode(
      parsed,
      shareId,
      allowedAttachmentIds,
      allowAttachmentLinks,
      referencedImageIds,
      trustedOrigin,
    );
    if (!sanitized || sanitized.type !== 'doc') {
      return { contentJson: EMPTY_SAFE_DOC_JSON, contentText: '', referencedImageIds };
    }
    const contentText = (sanitized.content ?? [])
      .map(collectBlockText)
      .filter((line) => line.length > 0)
      .join('\n');
    return {
      contentJson: JSON.stringify(sanitized),
      contentText,
      referencedImageIds,
    };
  } catch {
    return { contentJson: EMPTY_SAFE_DOC_JSON, contentText: '', referencedImageIds };
  }
}

export function docHasInlineImageAttachment(
  contentJson: string,
  shareId: string,
  attachmentId: string,
  trustedOrigin?: string,
): boolean {
  const { referencedImageIds } = sanitizeSharedTipTapDoc(
    contentJson,
    shareId,
    new Set([attachmentId]),
    false,
    trustedOrigin,
  );
  return referencedImageIds.has(attachmentId);
}
