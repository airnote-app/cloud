import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type NodeViewProps, NodeViewWrapper } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import { normalizeImageWidth } from '@client/components/editor/extensions/resizable-image';

const MIN_IMAGE_WIDTH = 80;

const WIDTH_PRESETS: Array<{
  label: string;
  ratio: number | null;
  titleKey: 'image.preset25' | 'image.preset50' | 'image.preset75' | 'image.preset100';
}> = [
  { label: '25%', ratio: 0.25, titleKey: 'image.preset25' },
  { label: '50%', ratio: 0.5, titleKey: 'image.preset50' },
  { label: '75%', ratio: 0.75, titleKey: 'image.preset75' },
  { label: '100%', ratio: null, titleKey: 'image.preset100' },
];

type ResizeHandleType = 'right' | 'bottom-right';

export function ResizableImageView({
  node,
  updateAttributes,
  selected,
  editor,
}: NodeViewProps) {
  const { t } = useTranslation('editor');
  const frameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  const [isEditable, setIsEditable] = useState<boolean>(() => editor.isEditable);
  const [draftWidth, setDraftWidth] = useState<number | null>(null);
  const [dragPercent, setDragPercent] = useState<number | null>(null);
  const [activeHandle, setActiveHandle] = useState<ResizeHandleType | null>(null);

  useEffect(() => {
    const syncEditable = () => {
      setIsEditable((prev) => (prev === editor.isEditable ? prev : editor.isEditable));
    };
    syncEditable();
    editor.on('transaction', syncEditable);
    editor.on('update', syncEditable);
    return () => {
      editor.off('transaction', syncEditable);
      editor.off('update', syncEditable);
    };
  }, [editor]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const getMaxContainerWidth = useCallback((): number => {
    // 优先测量图片直接父容器（.airnote-image-node）的可用内容宽度，
    // 确保图片位于表格单元格、列表项、引用块或提示卡内时，拖拽上限与百分比预设均精准匹配所在容器
    const host =
      frameRef.current?.parentElement ??
      (frameRef.current?.closest('.airnote-tiptap') as HTMLElement | null);
    if (!host) return 720;
    const style = window.getComputedStyle(host);
    const padX =
      (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    const innerWidth = host.clientWidth - padX;
    if (innerWidth <= 0) return 720;
    return Math.max(MIN_IMAGE_WIDTH, Math.floor(innerWidth));
  }, []);

  const persistedWidth = normalizeImageWidth(node.attrs.width);

  const activeWidth = draftWidth ?? persistedWidth;
  const isResizing = activeHandle !== null;

  const handleStartResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, handle: ResizeHandleType) => {
      if (!isEditable || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const imgEl = imgRef.current;
      if (!imgEl) return;

      const rect = imgEl.getBoundingClientRect();
      const startWidth = rect.width;
      const startHeight = rect.height;
      if (startWidth <= 0) return;

      const maxWidth = getMaxContainerWidth();
      const aspectRatio = startHeight > 0 ? startWidth / startHeight : 1;
      const startX = event.clientX;
      const startY = event.clientY;
      let latestWidth = Math.round(startWidth);
      let finished = false;

      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = handle === 'right' ? 'ew-resize' : 'nwse-resize';

      setActiveHandle(handle);
      setDraftWidth(latestWidth);
      setDragPercent(Math.min(100, Math.round((latestWidth / maxWidth) * 100)));

      const cleanup = () => {
        if (finished) return;
        finished = true;
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        cleanupDragRef.current = null;
        setActiveHandle(null);
        setDraftWidth(null);
        setDragPercent(null);
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        let delta = dx;
        if (handle === 'bottom-right') {
          const dyScaled = (moveEvent.clientY - startY) * aspectRatio;
          delta = Math.abs(dx) >= Math.abs(dyScaled) ? dx : dyScaled;
        }
        const clamped = Math.round(Math.min(maxWidth, Math.max(MIN_IMAGE_WIDTH, startWidth + delta)));
        latestWidth = clamped;
        setDraftWidth(clamped);
        setDragPercent(Math.min(100, Math.round((clamped / maxWidth) * 100)));
      };

      const onPointerUp = () => {
        const finalWidth = latestWidth;
        cleanup();
        if (Math.abs(finalWidth - Math.round(startWidth)) >= 1) {
          updateAttributes({ width: finalWidth, height: null });
        }
      };

      const onPointerCancel = () => {
        cleanup();
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          cleanup();
        }
      };

      cleanupDragRef.current = cleanup;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
    },
    [getMaxContainerWidth, isEditable, updateAttributes],
  );

  const handleResetWidth = useCallback(() => {
    if (!isEditable) return;
    updateAttributes({ width: null, height: null });
  }, [isEditable, updateAttributes]);

  const handleApplyPreset = useCallback(
    (ratio: number | null) => {
      if (!isEditable) return;
      if (ratio === null) {
        updateAttributes({ width: null, height: null });
        return;
      }
      const maxWidth = getMaxContainerWidth();
      const targetWidth = Math.max(MIN_IMAGE_WIDTH, Math.round(maxWidth * ratio));
      updateAttributes({ width: targetWidth, height: null });
    },
    [getMaxContainerWidth, isEditable, updateAttributes],
  );

  const isPresetActive = (ratio: number | null): boolean => {
    if (ratio === null) return persistedWidth === null;
    if (persistedWidth === null) return false;
    const maxWidth = getMaxContainerWidth();
    const expected = Math.max(MIN_IMAGE_WIDTH, Math.round(maxWidth * ratio));
    return Math.abs(persistedWidth - expected) <= 12;
  };

  const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const title = typeof node.attrs.title === 'string' ? node.attrs.title : undefined;

  return (
    <NodeViewWrapper className="airnote-image-node" data-drag-handle="">
      <div
        ref={frameRef}
        className={`airnote-image-frame${selected && isEditable ? ' is-selected' : ''}${
          isResizing ? ' is-resizing' : ''
        }`}
        style={{ width: activeWidth ? `${activeWidth}px` : undefined }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          title={title}
          draggable={false}
          style={{ width: activeWidth ? '100%' : undefined }}
        />

        {isEditable && (
          <>
            {/* 右侧边缘竖条拖拽手柄 */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('image.handleRightAria')}
              title={t('image.handleRightTitle')}
              data-resize-handle="right"
              className="airnote-image-handle airnote-image-handle-right"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerDown={(e) => handleStartResize(e, 'right')}
              onDoubleClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleResetWidth();
              }}
            />

            {/* 右下角圆点拖拽手柄 */}
            <div
              role="presentation"
              aria-label={t('image.handleCornerAria')}
              title={t('image.handleCornerTitle')}
              data-resize-handle="bottom-right"
              className="airnote-image-handle airnote-image-handle-corner"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerDown={(e) => handleStartResize(e, 'bottom-right')}
              onDoubleClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleResetWidth();
              }}
            />

            {/* 拖拽中的实时尺寸角标 */}
            {isResizing && draftWidth !== null && (
              <div className="airnote-image-size-badge font-mono-num" aria-live="polite">
                {draftWidth}px{dragPercent !== null ? ` · ${dragPercent}%` : ''}
              </div>
            )}

            {/* 选中态快捷宽度预设浮条 */}
            {selected && !isResizing && (
              <div
                className="airnote-image-toolbar crystal-popover"
                contentEditable={false}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => e.stopPropagation()}
              >
                {WIDTH_PRESETS.map((preset) => {
                  const active = isPresetActive(preset.ratio);
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      title={t(preset.titleKey)}
                      onClick={() => handleApplyPreset(preset.ratio)}
                      className="airnote-image-toolbar-btn font-mono-num"
                      style={{
                        background: active ? 'var(--brand-soft)' : 'transparent',
                        color: active ? 'var(--brand)' : 'var(--text-secondary)',
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}
