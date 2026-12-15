import { Marked, type Token, type Tokens, type TokenizerAndRendererExtension } from 'marked';

export interface TipTapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TipTapNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: TipTapMark[];
  content?: TipTapNode[];
}

export interface MarkdownParseResult {
  mode: 'inline' | 'blocks';
  content: TipTapNode[];
}

export interface MarkdownParseOptions {
  /** 是否允许将远程 http(s) 图片直接解析为 image 节点；离线桌面版 CSP 拦截外链图片时可设为 false，降级为可点击链接 */
  allowRemoteImages?: boolean;
}

interface HighlightToken {
  type: 'highlight';
  raw: string;
  text: string;
  tokens: Token[];
}

interface UnderlineToken {
  type: 'underline';
  raw: string;
  text: string;
  tokens: Token[];
}

const highlightExtension: TokenizerAndRendererExtension = {
  name: 'highlight',
  level: 'inline',
  start(src: string) {
    return src.indexOf('==');
  },
  tokenizer(src: string) {
    const match = /^==(?=\S)([\s\S]*?\S)==/.exec(src);
    if (!match) return undefined;
    const text = match[1] ?? '';
    return {
      type: 'highlight',
      raw: match[0],
      text,
      tokens: this.lexer.inlineTokens(text),
    } satisfies HighlightToken;
  },
};

const underlineExtension: TokenizerAndRendererExtension = {
  name: 'underline',
  level: 'inline',
  start(src: string) {
    return src.search(/<u>/i);
  },
  tokenizer(src: string) {
    const match = /^<u>([\s\S]+?)<\/u>/i.exec(src);
    if (!match) return undefined;
    const text = match[1] ?? '';
    return {
      type: 'underline',
      raw: match[0],
      text,
      tokens: this.lexer.inlineTokens(text),
    } satisfies UnderlineToken;
  },
};

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
});
markedInstance.use({ extensions: [highlightExtension, underlineExtension] });

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

export const SAFE_LINK_PROTOCOLS: ReadonlySet<string> = new Set([
  'http:',
  'https:',
  'mailto:',
  'tel:',
]);

export function isSafeMarkdownLinkUrl(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/attachments/')) return true;
  try {
    const parsed = new URL(trimmed);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function isSafeMarkdownImageUrl(rawSrc: string, allowRemote = true): boolean {
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/attachments/')) return true;
  if (!allowRemote) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 判断剪贴板的 text/html 是否包含真正的语义化富文本标签或 ProseMirror 内部选区。
 * - 从 AirNote / ProseMirror 编辑器内部复制的内容带有 `data-pm-slice`，必须走原生粘贴以免二次误解析；
 * - 含 `<pre>` / `<code>` 或其他语义标签的富文本交给 TipTap 原生 HTML 解析器；
 * - 从 VS Code / IDE 复制 Markdown 源码时仅携带 `<div>`/`<span>`/`<meta>` 高亮包装，不拦截后续 Markdown 识别。
 */
export function hasSemanticRichHtml(html: string): boolean {
  if (!html || !html.trim()) return false;
  if (/\bdata-pm-slice\b/i.test(html)) return true;
  return /<(?:h[1-6]|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|pre|code|strong|b|em|i|u|s|del|mark|a|img|hr)(?=[\s/>])/i.test(
    html,
  );
}

const SINGLE_URL_RE = /^(?:https?:\/\/|mailto:|tel:)\S+$/i;

/**
 * 探测纯文本是否包含明确的 Markdown 语法特征，避免误伤普通文本或单条 URL 粘贴。
 */
export function looksLikeMarkdown(raw: string): boolean {
  const text = raw.replace(/\r\n?/g, '\n');
  const trimmed = text.trim();
  if (!trimmed) return false;
  // 单条 URL 交给 TipTap Link 的 linkOnPaste 原生处理
  if (SINGLE_URL_RE.test(trimmed)) return false;

  // 块级 Markdown 特征
  if (/^[ \t]{0,3}#{1,6}[ \t]+\S/m.test(text)) return true;
  if (/^[ \t]{0,3}(?:```|~~~)/m.test(text)) return true;
  if (/^[ \t]{0,3}>[ \t]+\S/m.test(text)) return true;
  if (/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/m.test(text)) return true;
  if (/^[ \t]*[-*+][ \t]+\S/m.test(text)) return true;
  if (/^[ \t]*\d+\.[ \t]+\S/m.test(text)) return true;
  if (/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/m.test(text)) return true;
  if (
    /^\|?.+\|.+\n[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m.test(text)
  ) {
    return true;
  }

  // 行内 Markdown 特征
  if (/\*\*(?=\S)[\s\S]+?\S\*\*/.test(text)) return true;
  if (/(?:^|[^\w])__(?=\S)[\s\S]+?\S__(?=$|[^\w])/.test(text)) return true;
  if (/(?<!\*)\*(?!\s)(?:[^*\n]|\\\*)+?(?<!\s)\*(?!\*)/.test(text)) return true;
  if (/~~(?=\S)[^~\n]+?\S~~/.test(text)) return true;
  if (/==(?=\S)[^=\n]+?\S==/.test(text)) return true;
  if (/`[^`\n]+`/.test(text)) return true;
  if (/!\[[^\]\n]*\]\((?:https?:\/\/|\/api\/attachments\/)[^)\s]+(?:\s+"[^"]*")?\)/.test(text)) {
    return true;
  }
  if (
    /\[[^\]\n]+\]\((?:https?:\/\/|mailto:|tel:|\/api\/attachments\/)[^)\s]+(?:\s+"[^"]*")?\)/.test(
      text,
    )
  ) {
    return true;
  }
  if (/<u>[\s\S]+?<\/u>/i.test(text)) return true;

  return false;
}

type InlineOrImage =
  | { kind: 'inline'; node: TipTapNode }
  | { kind: 'image'; node: TipTapNode };

function pushTextNode(out: InlineOrImage[], rawText: string, marks: TipTapMark[]): void {
  if (!rawText) return;
  const node: TipTapNode =
    marks.length > 0 ? { type: 'text', text: rawText, marks: [...marks] } : { type: 'text', text: rawText };
  out.push({ kind: 'inline', node });
}

function appendMark(marks: TipTapMark[], next: TipTapMark): TipTapMark[] {
  if (marks.some((m) => m.type === next.type)) return marks;
  return [...marks, next];
}

function convertInlineTokens(
  tokens: Token[] | undefined,
  marks: TipTapMark[],
  allowBlockImages: boolean,
  allowRemoteImages: boolean,
): InlineOrImage[] {
  if (!tokens || tokens.length === 0) return [];
  const out: InlineOrImage[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case 'checkbox':
        // taskItem 的勾选态已映射到 attrs.checked，跳过 checkbox token
        break;

      case 'text': {
        const textToken = token as Tokens.Text;
        if (textToken.tokens && textToken.tokens.length > 0) {
          out.push(
            ...convertInlineTokens(textToken.tokens, marks, allowBlockImages, allowRemoteImages),
          );
        } else {
          pushTextNode(out, decodeHtmlEntities(textToken.text), marks);
        }
        break;
      }

      case 'escape': {
        const esc = token as Tokens.Escape;
        pushTextNode(out, decodeHtmlEntities(esc.text), marks);
        break;
      }

      case 'strong': {
        const strong = token as Tokens.Strong;
        out.push(
          ...convertInlineTokens(
            strong.tokens,
            appendMark(marks, { type: 'bold' }),
            allowBlockImages,
            allowRemoteImages,
          ),
        );
        break;
      }

      case 'em': {
        const em = token as Tokens.Em;
        out.push(
          ...convertInlineTokens(
            em.tokens,
            appendMark(marks, { type: 'italic' }),
            allowBlockImages,
            allowRemoteImages,
          ),
        );
        break;
      }

      case 'del': {
        const del = token as Tokens.Del;
        out.push(
          ...convertInlineTokens(
            del.tokens,
            appendMark(marks, { type: 'strike' }),
            allowBlockImages,
            allowRemoteImages,
          ),
        );
        break;
      }

      case 'highlight': {
        const hl = token as unknown as HighlightToken;
        out.push(
          ...convertInlineTokens(
            hl.tokens,
            appendMark(marks, { type: 'highlight' }),
            allowBlockImages,
            allowRemoteImages,
          ),
        );
        break;
      }

      case 'underline': {
        const ul = token as unknown as UnderlineToken;
        out.push(
          ...convertInlineTokens(
            ul.tokens,
            appendMark(marks, { type: 'underline' }),
            allowBlockImages,
            allowRemoteImages,
          ),
        );
        break;
      }

      case 'codespan': {
        const code = token as Tokens.Codespan;
        // ProseMirror 默认 code mark 不与其他格式混叠或可正常叠加，保留外层 link 等
        pushTextNode(out, decodeHtmlEntities(code.text), appendMark(marks, { type: 'code' }));
        break;
      }

      case 'br': {
        out.push({ kind: 'inline', node: { type: 'hardBreak' } });
        break;
      }

      case 'link': {
        const link = token as Tokens.Link;
        const href = (link.href ?? '').trim();
        if (isSafeMarkdownLinkUrl(href)) {
          const linkMark: TipTapMark = {
            type: 'link',
            attrs: {
              href,
              target: '_blank',
              rel: 'noopener noreferrer nofollow',
            },
          };
          const childItems =
            link.tokens && link.tokens.length > 0
              ? convertInlineTokens(
                  link.tokens,
                  appendMark(marks, linkMark),
                  allowBlockImages,
                  allowRemoteImages,
                )
              : [];
          if (childItems.length > 0) {
            out.push(...childItems);
          } else {
            pushTextNode(out, decodeHtmlEntities(link.text || href), appendMark(marks, linkMark));
          }
        } else {
          // 拦截不安全协议（如 javascript:），退化为纯文本保留
          pushTextNode(out, decodeHtmlEntities(link.text || link.raw), marks);
        }
        break;
      }

      case 'image': {
        const img = token as Tokens.Image;
        const src = (img.href ?? '').trim();
        const alt = decodeHtmlEntities(img.text ?? '');
        const title = img.title ? decodeHtmlEntities(img.title) : null;
        if (allowBlockImages && isSafeMarkdownImageUrl(src, allowRemoteImages)) {
          const attrs: Record<string, unknown> = { src };
          if (alt) attrs.alt = alt;
          if (title) attrs.title = title;
          out.push({ kind: 'image', node: { type: 'image', attrs } });
        } else if (!allowRemoteImages && isSafeMarkdownImageUrl(src, true)) {
          // 离线桌面版 CSP 禁止加载远程 http(s) 图片，优雅降级为可点击链接避免裂图
          const linkMark: TipTapMark = {
            type: 'link',
            attrs: {
              href: src,
              target: '_blank',
              rel: 'noopener noreferrer nofollow',
            },
          };
          pushTextNode(out, alt ? `🖼 ${alt}` : src, appendMark(marks, linkMark));
        } else {
          pushTextNode(out, alt || img.raw, marks);
        }
        break;
      }

      case 'html': {
        const htmlToken = token as Tokens.HTML | Tokens.Tag;
        if (/^<br\s*\/?>$/i.test(htmlToken.raw.trim())) {
          out.push({ kind: 'inline', node: { type: 'hardBreak' } });
        } else {
          pushTextNode(out, htmlToken.raw, marks);
        }
        break;
      }

      default: {
        if ('raw' in token && typeof token.raw === 'string' && token.raw) {
          pushTextNode(out, token.raw, marks);
        }
        break;
      }
    }
  }

  return out;
}

function isWhitespaceOnlyInline(nodes: TipTapNode[]): boolean {
  return nodes.every((n) => n.type === 'text' && !(n.text ?? '').trim());
}

/**
 * 将一段可能混排图片的行内流拆分为符合 TipTap Schema 的块级节点数组（paragraph / image）。
 */
function buildParagraphAndImageBlocks(items: InlineOrImage[]): TipTapNode[] {
  const blocks: TipTapNode[] = [];
  let currentInline: TipTapNode[] = [];

  const flushParagraph = (skipIfWhitespaceOnly: boolean) => {
    if (currentInline.length === 0) return;
    if (skipIfWhitespaceOnly && isWhitespaceOnlyInline(currentInline)) {
      currentInline = [];
      return;
    }
    blocks.push({ type: 'paragraph', content: currentInline });
    currentInline = [];
  };

  const hasImage = items.some((item) => item.kind === 'image');
  for (const item of items) {
    if (item.kind === 'image') {
      flushParagraph(true);
      blocks.push(item.node);
    } else {
      currentInline.push(item.node);
    }
  }
  flushParagraph(hasImage);

  return blocks;
}

function stripLeadingSpaceInFirstText(nodes: TipTapNode[]): TipTapNode[] {
  if (nodes.length === 0) return nodes;
  const first = nodes[0];
  if (first && first.type === 'text' && typeof first.text === 'string' && first.text.startsWith(' ')) {
    const trimmed = first.text.slice(1);
    if (!trimmed) return nodes.slice(1);
    return [{ ...first, text: trimmed }, ...nodes.slice(1)];
  }
  return nodes;
}

function convertListItemTokens(item: Tokens.ListItem, allowRemoteImages: boolean): TipTapNode[] {
  const blocks: TipTapNode[] = [];
  let pendingInline: InlineOrImage[] = [];

  const flushPending = () => {
    if (pendingInline.length === 0) return;
    const built = buildParagraphAndImageBlocks(pendingInline);
    blocks.push(...built);
    pendingInline = [];
  };

  for (const token of item.tokens) {
    if (token.type === 'checkbox' || token.type === 'space') {
      continue;
    }
    if (token.type === 'text') {
      const textToken = token as Tokens.Text;
      const inlineItems = textToken.tokens
        ? convertInlineTokens(textToken.tokens, [], true, allowRemoteImages)
        : convertInlineTokens([textToken], [], true, allowRemoteImages);
      pendingInline.push(...inlineItems);
    } else {
      flushPending();
      blocks.push(...convertBlockToken(token, allowRemoteImages));
    }
  }
  flushPending();

  // TaskItem 的首个文本节点有时在 checkbox 后带有一个前导空格，清理掉避免视觉偏移
  if (item.task && blocks[0]?.type === 'paragraph' && blocks[0].content) {
    const cleaned = stripLeadingSpaceInFirstText(blocks[0].content);
    blocks[0] = cleaned.length > 0 ? { type: 'paragraph', content: cleaned } : { type: 'paragraph' };
  }

  // TipTap listItem / taskItem 要求以 paragraph 开头（content: 'paragraph block*'）
  if (blocks.length === 0) {
    return [{ type: 'paragraph' }];
  }
  if (blocks[0].type !== 'paragraph') {
    return [{ type: 'paragraph' }, ...blocks];
  }
  return blocks;
}

function convertListToken(list: Tokens.List, allowRemoteImages: boolean): TipTapNode[] {
  const result: TipTapNode[] = [];
  let i = 0;

  while (i < list.items.length) {
    const isTaskRun = Boolean(list.items[i]?.task);
    const runItems: Tokens.ListItem[] = [];
    while (i < list.items.length && Boolean(list.items[i]?.task) === isTaskRun) {
      runItems.push(list.items[i]);
      i += 1;
    }

    if (isTaskRun) {
      result.push({
        type: 'taskList',
        content: runItems.map((item) => ({
          type: 'taskItem',
          attrs: { checked: Boolean(item.checked) },
          content: convertListItemTokens(item, allowRemoteImages),
        })),
      });
    } else if (list.ordered) {
      const startNum = typeof list.start === 'number' && list.start > 0 ? list.start : 1;
      const attrs = startNum !== 1 ? { start: startNum } : undefined;
      result.push({
        type: 'orderedList',
        ...(attrs ? { attrs } : {}),
        content: runItems.map((item) => ({
          type: 'listItem',
          content: convertListItemTokens(item, allowRemoteImages),
        })),
      });
    } else {
      result.push({
        type: 'bulletList',
        content: runItems.map((item) => ({
          type: 'listItem',
          content: convertListItemTokens(item, allowRemoteImages),
        })),
      });
    }
  }

  return result;
}

function convertTableCell(
  cell: Tokens.TableCell,
  cellType: 'tableHeader' | 'tableCell',
  allowRemoteImages: boolean,
): TipTapNode {
  const items = convertInlineTokens(cell.tokens, [], true, allowRemoteImages);
  const blocks = buildParagraphAndImageBlocks(items);
  return {
    type: cellType,
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }],
  };
}

function convertTableToken(table: Tokens.Table, allowRemoteImages: boolean): TipTapNode {
  const rows: TipTapNode[] = [];
  if (table.header.length > 0) {
    rows.push({
      type: 'tableRow',
      content: table.header.map((cell) => convertTableCell(cell, 'tableHeader', allowRemoteImages)),
    });
  }
  for (const row of table.rows) {
    if (row.length === 0) continue;
    rows.push({
      type: 'tableRow',
      content: row.map((cell) => convertTableCell(cell, 'tableCell', allowRemoteImages)),
    });
  }
  return {
    type: 'table',
    content: rows.length > 0 ? rows : [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
  };
}

function tryExtractAirNoteCallout(blocks: TipTapNode[]): TipTapNode[] | null {
  const first = blocks[0];
  if (!first || first.type !== 'paragraph' || !first.content || first.content.length === 0) {
    return null;
  }
  const firstInline = first.content[0];
  if (!firstInline || firstInline.type !== 'text' || typeof firstInline.text !== 'string') {
    return null;
  }
  const match = /^💎(?:\s+|$)/.exec(firstInline.text);
  if (!match) return null;

  const restText = firstInline.text.slice(match[0].length);
  const nextFirstContent = restText
    ? [{ ...firstInline, text: restText }, ...first.content.slice(1)]
    : first.content.slice(1);
  const nextFirst: TipTapNode =
    nextFirstContent.length > 0 ? { type: 'paragraph', content: nextFirstContent } : { type: 'paragraph' };
  return [nextFirst, ...blocks.slice(1)];
}

function convertBlockToken(token: Token, allowRemoteImages: boolean): TipTapNode[] {
  switch (token.type) {
    case 'space':
    case 'def':
      return [];

    case 'heading': {
      const heading = token as Tokens.Heading;
      // AirNote 的 StarterKit 配置了 heading levels: [1, 2, 3]
      const level = Math.min(Math.max(heading.depth, 1), 3);
      const items = convertInlineTokens(heading.tokens, [], false, allowRemoteImages);
      const inlineNodes = items.map((item) => item.node);
      return [
        inlineNodes.length > 0
          ? { type: 'heading', attrs: { level }, content: inlineNodes }
          : { type: 'heading', attrs: { level } },
      ];
    }

    case 'paragraph': {
      const para = token as Tokens.Paragraph;
      const items = convertInlineTokens(para.tokens, [], true, allowRemoteImages);
      const blocks = buildParagraphAndImageBlocks(items);
      return blocks.length > 0 ? blocks : [{ type: 'paragraph' }];
    }

    case 'code': {
      const code = token as Tokens.Code;
      const language = (code.lang ?? '').trim().split(/\s+/)[0] || null;
      const text = code.text ?? '';
      return [
        {
          type: 'codeBlock',
          attrs: { language },
          ...(text ? { content: [{ type: 'text', text }] } : {}),
        },
      ];
    }

    case 'blockquote': {
      const bq = token as Tokens.Blockquote;
      const inner = convertBlockTokens(bq.tokens, allowRemoteImages);
      const safeInner = inner.length > 0 ? inner : [{ type: 'paragraph' }];
      const calloutContent = tryExtractAirNoteCallout(safeInner);
      if (calloutContent) {
        return [{ type: 'callout', content: calloutContent }];
      }
      return [{ type: 'blockquote', content: safeInner }];
    }

    case 'list':
      return convertListToken(token as Tokens.List, allowRemoteImages);

    case 'table':
      return [convertTableToken(token as Tokens.Table, allowRemoteImages)];

    case 'hr':
      return [{ type: 'horizontalRule' }];

    case 'html': {
      const htmlToken = token as Tokens.HTML;
      const raw = htmlToken.raw.trim();
      if (!raw) return [];
      if (/^<hr\s*\/?>$/i.test(raw)) {
        return [{ type: 'horizontalRule' }];
      }
      const underlineMatch = /^<u>([\s\S]+?)<\/u>$/i.exec(raw);
      if (underlineMatch) {
        const innerTokens = markedInstance.Lexer.lexInline(
          underlineMatch[1] ?? '',
          markedInstance.defaults,
        );
        const items = convertInlineTokens(
          innerTokens,
          [{ type: 'underline' }],
          false,
          allowRemoteImages,
        );
        const inlineNodes = items.map((item) => item.node);
        return inlineNodes.length > 0 ? [{ type: 'paragraph', content: inlineNodes }] : [];
      }
      return [{ type: 'paragraph', content: [{ type: 'text', text: raw }] }];
    }

    case 'text': {
      const textToken = token as Tokens.Text;
      const items = textToken.tokens
        ? convertInlineTokens(textToken.tokens, [], true, allowRemoteImages)
        : convertInlineTokens([textToken], [], true, allowRemoteImages);
      return buildParagraphAndImageBlocks(items);
    }

    default: {
      if ('raw' in token && typeof token.raw === 'string' && token.raw.trim()) {
        return [{ type: 'paragraph', content: [{ type: 'text', text: token.raw.trim() }] }];
      }
      return [];
    }
  }
}

function convertBlockTokens(tokens: Token[], allowRemoteImages: boolean): TipTapNode[] {
  const blocks: TipTapNode[] = [];
  for (const token of tokens) {
    blocks.push(...convertBlockToken(token, allowRemoteImages));
  }
  return blocks;
}

/**
 * 将 Markdown 字符串解析为可直接传给 TipTap `insertContent()` 的节点数组。
 * - 若结果为单个普通段落，返回 `mode: 'inline'` 及其行内节点，以便在句子中间无缝粘贴不折行；
 * - 若包含标题/列表/表格/代码块/图片/多段落，返回 `mode: 'blocks'` 及完整块级节点。
 */
export function parseMarkdownToTipTap(
  markdown: string,
  options: MarkdownParseOptions = {},
): MarkdownParseResult {
  const allowRemoteImages = options.allowRemoteImages ?? true;
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const tokens = markedInstance.lexer(normalized);
  const blocks = convertBlockTokens(tokens, allowRemoteImages);

  if (
    blocks.length === 1 &&
    blocks[0]?.type === 'paragraph' &&
    blocks[0].content &&
    blocks[0].content.length > 0
  ) {
    return {
      mode: 'inline',
      content: blocks[0].content,
    };
  }

  return {
    mode: 'blocks',
    content: blocks,
  };
}
