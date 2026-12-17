import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { Highlight } from '@tiptap/extension-highlight';
import { Table } from '@tiptap/extension-table';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableRow } from '@tiptap/extension-table-row';
import { TaskItem } from '@tiptap/extension-task-item';
import { TaskList } from '@tiptap/extension-task-list';
import { StarterKit } from '@tiptap/starter-kit';
import { common, createLowlight } from 'lowlight';
import { Callout } from '@client/components/editor/extensions/callout';
import {
  normalizeImageWidth,
  ResizableImage,
} from '@client/components/editor/extensions/resizable-image';
import { tiptapJsonToMarkdown } from '@client/utils/markdown';
import {
  hasSemanticRichHtml,
  looksLikeMarkdown,
  parseMarkdownToTipTap,
  type TipTapNode,
} from '@client/utils/markdown-paste';

const lowlight = createLowlight(common);

const editorSchema = getSchema([
  StarterKit.configure({
    codeBlock: false,
    heading: { levels: [1, 2, 3] },
    link: {
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
    },
  }),
  Highlight,
  TaskList,
  TaskItem.configure({ nested: true }),
  CodeBlockLowlight.configure({ lowlight }),
  Table.configure({ resizable: false }),
  TableRow,
  TableHeader,
  TableCell,
  ResizableImage.configure({ inline: false, allowBase64: false }),
  Callout,
]);

function assertValidSchemaNodes(result: ReturnType<typeof parseMarkdownToTipTap>): void {
  const docContent: TipTapNode[] =
    result.mode === 'inline'
      ? [{ type: 'paragraph', content: result.content }]
      : result.content;

  // 递归校验无空文本节点
  const checkNoEmptyText = (nodes: TipTapNode[]) => {
    for (const node of nodes) {
      if (node.type === 'text') {
        expect(node.text && node.text.length > 0).toBe(true);
      }
      if (node.content) checkNoEmptyText(node.content);
    }
  };
  checkNoEmptyText(docContent);

  // 通过真实 ProseMirror Schema 校验
  const pmDoc = editorSchema.nodeFromJSON({
    type: 'doc',
    content: docContent,
  });
  expect(pmDoc.type.name).toBe('doc');
}

describe('markdown-paste detection helpers', () => {
  it('distinguishes semantic rich HTML from IDE syntax-highlighted HTML', () => {
    expect(hasSemanticRichHtml('')).toBe(false);
    expect(
      hasSemanticRichHtml(
        `<meta charset='utf-8'><div style="color:#ccc"><div><span style="color:#569cd6"># Title</span></div></div>`,
      ),
    ).toBe(false);
    expect(hasSemanticRichHtml('<p>plain paragraph</p>')).toBe(false);
    expect(hasSemanticRichHtml('<h2>Heading</h2><p><strong>Bold</strong></p>')).toBe(true);
    expect(hasSemanticRichHtml('<ul><li>Item</li></ul>')).toBe(true);
    expect(hasSemanticRichHtml('<table><tr><td>Cell</td></tr></table>')).toBe(true);
    expect(hasSemanticRichHtml('<a href="https://example.com">Link</a>')).toBe(true);
    // ProseMirror 内部复制（含 data-pm-slice）与代码块（<pre>/<code>）必须视为富文本，避免二次按 Markdown 改写
    expect(
      hasSemanticRichHtml(
        '<p data-pm-slice="1 1 []">price is 5*3*2 items</p>',
      ),
    ).toBe(true);
    expect(
      hasSemanticRichHtml('<pre><code># install deps\nnpm ci\n- not a list</code></pre>'),
    ).toBe(true);
    expect(hasSemanticRichHtml('<code>const x = 1;</code>')).toBe(true);
  });

  it('identifies Markdown without false positives on plain text, bare URLs, or unsupported relative links', () => {
    expect(looksLikeMarkdown('')).toBe(false);
    expect(looksLikeMarkdown('普通的一段文字\n第二行也没有格式')).toBe(false);
    expect(looksLikeMarkdown('https://example.com/foo_bar?a=1&b=2')).toBe(false);
    expect(looksLikeMarkdown('my_var_name = another_var_name')).toBe(false);
    expect(looksLikeMarkdown('3 * 4 * 5 = 60')).toBe(false);
    expect(looksLikeMarkdown('-5 degrees today')).toBe(false);
    expect(looksLikeMarkdown('[站内路径](/notes/1)')).toBe(false);

    expect(looksLikeMarkdown('# 一级标题')).toBe(true);
    expect(looksLikeMarkdown('## 二级小节\n正文内容')).toBe(true);
    expect(looksLikeMarkdown('```ts\nconst x = 1;\n```')).toBe(true);
    expect(looksLikeMarkdown('- [x] 已完成\n- [ ] 待完成')).toBe(true);
    expect(looksLikeMarkdown('- 列表项 A\n- 列表项 B')).toBe(true);
    expect(looksLikeMarkdown('1. 第一步\n2. 第二步')).toBe(true);
    expect(looksLikeMarkdown('> 引用文本')).toBe(true);
    expect(looksLikeMarkdown('| 姓名 | 角色 |\n| --- | --- |\n| Alice | Admin |')).toBe(true);
    expect(looksLikeMarkdown('这是 **加粗** 和 ==高亮==')).toBe(true);
    expect(looksLikeMarkdown('查看 [文档](https://example.com)')).toBe(true);
    expect(looksLikeMarkdown('下载 [附件](/api/attachments/att-1)')).toBe(true);
    expect(looksLikeMarkdown('使用 `npm test` 验证')).toBe(true);
  });
});

describe('parseMarkdownToTipTap conversion', () => {
  it('parses headings (clamping H4-H6 to H3) and inline marks into valid schema nodes', () => {
    const md = [
      '# 标题一',
      '#### 标题四降级为三',
      '',
      '包含 **加粗**、*斜体*、~~删除线~~、==荧光高亮==、<u>下划线</u>、`const a = 1 < 2` 和 [AirNote](https://airnote.uk)。',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);
    expect(parsed.mode).toBe('blocks');
    expect(parsed.content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    expect(parsed.content[1]).toMatchObject({ type: 'heading', attrs: { level: 3 } });

    const para = parsed.content[2];
    expect(para.type).toBe('paragraph');
    const serialized = JSON.stringify(para);
    expect(serialized).toContain('"type":"bold"');
    expect(serialized).toContain('"type":"italic"');
    expect(serialized).toContain('"type":"strike"');
    expect(serialized).toContain('"type":"highlight"');
    expect(serialized).toContain('"type":"underline"');
    expect(serialized).toContain('"type":"code"');
    expect(serialized).toContain('const a = 1 < 2');
    expect(serialized).toContain('https://airnote.uk');
  });

  it('returns inline mode for a single formatted paragraph so mid-sentence paste stays inline', () => {
    const parsed = parseMarkdownToTipTap('请参考 [**官方文档**](https://example.com/docs)');
    assertValidSchemaNodes(parsed);
    expect(parsed.mode).toBe('inline');
    expect(parsed.content[0]).toMatchObject({ type: 'text', text: '请参考 ' });
    expect(parsed.content[1]).toMatchObject({
      type: 'text',
      text: '官方文档',
    });
    const markTypes = (parsed.content[1]?.marks ?? []).map((m) => m.type).sort();
    expect(markTypes).toEqual(['bold', 'link']);
  });

  it('parses nested bullet, ordered, and task lists accurately', () => {
    const md = [
      '- [x] 完成需求评审',
      '- [ ] 开发实现',
      '  - 子任务一',
      '  - 子任务二',
      '',
      '3. 第三项',
      '4. 第四项',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);
    expect(parsed.mode).toBe('blocks');
    expect(parsed.content[0]?.type).toBe('taskList');
    const items = parsed.content[0]?.content ?? [];
    expect(items[0]).toMatchObject({ type: 'taskItem', attrs: { checked: true } });
    expect(items[1]).toMatchObject({ type: 'taskItem', attrs: { checked: false } });
    expect(items[1]?.content?.[1]?.type).toBe('bulletList');

    expect(parsed.content[1]).toMatchObject({
      type: 'orderedList',
      attrs: { start: 3 },
    });
  });

  it('parses GFM tables with inline formatting and line breaks', () => {
    const md = [
      '| 功能 | 状态 | 说明 |',
      '| --- | --- | --- |',
      '| **Markdown 粘贴** | `完成` | 第一行<br>第二行 |',
      '| 图片缩放 | 进行中 | |',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);
    expect(parsed.content[0]?.type).toBe('table');
    const rows = parsed.content[0]?.content ?? [];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.content?.[0]?.type).toBe('tableHeader');
    expect(rows[1]?.content?.[0]?.type).toBe('tableCell');
    expect(JSON.stringify(rows[1]?.content?.[2])).toContain('"type":"hardBreak"');
  });

  it('parses fenced code blocks with language and does not parse markdown inside code', () => {
    const md = ['```typescript', '# not a heading', 'const x = "**not bold**";', '```'].join('\n');
    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);
    expect(parsed.content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'typescript' },
        content: [{ type: 'text', text: '# not a heading\nconst x = "**not bold**";' }],
      },
    ]);
  });

  it('round-trips AirNote callouts (> 💎 ...) and standard blockquotes', () => {
    const md = [
      '> 💎 这是一张琉璃提示卡',
      '> 支持多行内容',
      '',
      '> 这是普通引用',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);
    expect(parsed.content[0]?.type).toBe('callout');
    expect(parsed.content[1]?.type).toBe('blockquote');

    const exported = tiptapJsonToMarkdown(JSON.stringify({ type: 'doc', content: parsed.content }));
    expect(exported).toContain('> 💎 这是一张琉璃提示卡');
    expect(exported).toContain('> 这是普通引用');
  });

  it('splits block images out of paragraphs and blocks unsafe protocols / raw HTML XSS', () => {
    const md = [
      '说明前文 ![架构图](/api/attachments/att-1) 说明后文',
      '',
      '![恶意图片](data:image/svg+xml;base64,PHN2Zz4=)',
      '',
      '[恶意链接](javascript:alert(1))',
      '',
      '<script>alert("xss")</script>',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md);
    assertValidSchemaNodes(parsed);

    expect(parsed.content[0]).toMatchObject({ type: 'paragraph' });
    expect(parsed.content[1]).toEqual({
      type: 'image',
      attrs: { src: '/api/attachments/att-1', alt: '架构图' },
    });
    expect(parsed.content[2]).toMatchObject({ type: 'paragraph' });

    const fullJson = JSON.stringify(parsed.content);
    // 禁止 data: 图片与 javascript: 链接进入属性
    expect(fullJson).not.toContain('"src":"data:');
    expect(fullJson).not.toContain('"href":"javascript:');
    // Raw script 标签仅保留为纯文本，不作为 HTML 节点注入
    expect(fullJson).toContain('<script>alert(\\"xss\\")</script>');
  });

  it('degrades remote images to clickable links when allowRemoteImages is false (Desktop CSP)', () => {
    const md = [
      '![本地附件](/api/attachments/att-local)',
      '',
      '![远程架构图](https://example.com/arch.png)',
    ].join('\n');

    const parsed = parseMarkdownToTipTap(md, { allowRemoteImages: false });
    assertValidSchemaNodes(parsed);

    expect(parsed.content[0]).toEqual({
      type: 'image',
      attrs: { src: '/api/attachments/att-local', alt: '本地附件' },
    });
    expect(parsed.content[1]).toMatchObject({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: '🖼 远程架构图',
          marks: [
            {
              type: 'link',
              attrs: { href: 'https://example.com/arch.png' },
            },
          ],
        },
      ],
    });
  });

  it('normalizes image pixel widths strictly while preserving legacy numeric string widths', () => {
    expect(normalizeImageWidth(420)).toBe(420);
    expect(normalizeImageWidth(320.6)).toBe(321);
    expect(normalizeImageWidth('600')).toBe(600);
    expect(normalizeImageWidth('420px')).toBe(420);
    expect(normalizeImageWidth(' 300.4PX ')).toBe(300);

    // 拒绝百分比、相对单位及非法值
    expect(normalizeImageWidth('100%')).toBeNull();
    expect(normalizeImageWidth('50%')).toBeNull();
    expect(normalizeImageWidth('50vw')).toBeNull();
    expect(normalizeImageWidth('auto')).toBeNull();
    expect(normalizeImageWidth('0')).toBeNull();
    expect(normalizeImageWidth('-120')).toBeNull();
    expect(normalizeImageWidth(0)).toBeNull();
    expect(normalizeImageWidth(Number.NaN)).toBeNull();
    expect(normalizeImageWidth(null)).toBeNull();

    const pmDoc = editorSchema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: { src: '/api/attachments/img-1', alt: '截图', width: 420 },
        },
        {
          type: 'image',
          attrs: { src: '/api/attachments/img-legacy', alt: '旧笔记图片', width: '600' },
        },
      ],
    });
    const json = pmDoc.toJSON() as { content: Array<{ type: string; attrs: Record<string, unknown> }> };
    expect(json.content[0]).toMatchObject({
      type: 'image',
      attrs: {
        src: '/api/attachments/img-1',
        alt: '截图',
        width: 420,
        height: null,
      },
    });
    expect(normalizeImageWidth(json.content[1]?.attrs.width)).toBe(600);
  });
});
