import { Image } from '@tiptap/extension-image';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { ResizableImageView } from '@client/components/editor/ResizableImageView';

const PIXEL_WIDTH_RE = /^(\d+(?:\.\d+)?)(?:px)?$/i;

/**
 * 严格规范化图片像素宽度：
 * - 接受正有限数字（如 420）及纯数字/px 字符串（兼容旧版 TipTap 存入的 "600" 或 "420px"）；
 * - 拒绝百分比（"100%"、"50%"）、相对单位（"50vw"）、"auto" 及非正数，避免误把百分比当作像素值。
 */
export function normalizeImageWidth(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  if (typeof raw === 'string') {
    const match = PIXEL_WIDTH_RE.exec(raw.trim());
    if (!match) return null;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
  }
  return null;
}

export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element) =>
          normalizeImageWidth(element.getAttribute('width')) ??
          normalizeImageWidth(element.style.width),
        renderHTML: (attributes) => {
          const width = normalizeImageWidth(attributes.width);
          if (!width) return {};
          return {
            width: String(width),
            style: `width: ${width}px; height: auto;`,
          };
        },
      },
      // 始终保持 height: auto 以确保桌面端与移动端跨屏等比自适应不拉伸变形
      height: {
        default: null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});
