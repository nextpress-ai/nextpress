import React, { useCallback } from "react";
import type { JSX } from "react";
import { Image as ImageIcon } from "lucide-react";
import { createBlockDefinition } from "../createBlockDefinition";
import { useImageResize } from "./use-image-resize";
import { type ImageContent } from "./image-model";
import { IMAGE_DEFAULT_CONTENT } from "@shared/block-catalog/media-blocks";
import { catalogMeta } from "../catalog-meta";
import { ImageSettings } from "./image-settings";
import { imageFrame } from "@shared/image-frame";

const positivePx = (value: string | undefined): number | undefined => {
  if (!value || !/^\d+(\.\d+)?$/.test(value.trim())) return undefined;
  const parsed = Number(value);
  return parsed > 0 ? Math.round(parsed) : undefined;
};

// ============================================================================
// RENDERER
// ============================================================================

interface ImageRendererProps {
  content: ImageContent;
  styles?: React.CSSProperties;
  isEditing?: boolean;
  isSelected?: boolean;
  isPreview?: boolean;
  onStylesChange?: (updates: Partial<React.CSSProperties>) => void;
  onIntrinsicSize?: (size: { width: number; height: number }) => void;
}

const HANDLE_POSITIONS = {
  'bottom-right': { bottom: -6, right: -6 },
  'bottom-left': { bottom: -6, left: -6 },
} as const;

function ImageRenderer({
  content,
  styles,
  isEditing,
  isSelected,
  isPreview,
  onStylesChange,
  onIntrinsicSize,
}: ImageRendererProps): JSX.Element | null {
  const url = content?.kind === "media" && content.mediaType === "image" ? content.url : "";
  const alt = content?.alt;
  const caption = content?.caption;
  const align = content?.align;
  const sizeSlug = content?.sizeSlug;
  const className = content?.className;
  const linkDestination = content?.linkDestination || "none";
  const href = content?.href;
  const linkTarget = content?.linkTarget || content?.target;
  const rel = content?.rel;
  const title = content?.title;

  const showHandles = isEditing && isSelected;

  const handleResizeEnd = useCallback(
    (width: number) => {
      onStylesChange?.({ width: `${width}px`, height: "auto", maxWidth: "100%" });
    },
    [onStylesChange],
  );

  const { imgRef, createHandleMouseDown, resizeByKeyboard } = useImageResize({
    onResizeEnd: handleResizeEnd,
  });

  const handleResizeKeyDown = useCallback(
    (corner: keyof typeof HANDLE_POSITIONS, event: React.KeyboardEvent) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        resizeByKeyboard(corner, 8);
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        resizeByKeyboard(corner, -8);
      }
    },
    [resizeByKeyboard],
  );

  if (!url) return null;

  const intrinsicWidth = positivePx(content?.intrinsicWidth);
  const intrinsicHeight = positivePx(content?.intrinsicHeight);
  const frame = imageFrame({
    objectFit: content?.objectFit,
    aspectRatio: content?.aspectRatio,
    intrinsicWidth,
    intrinsicHeight,
    styles,
  });
  const wrapperClasses = [
    "wp-block-image",
    sizeSlug ? `size-${sizeSlug}` : "",
    align ? `align${align}` : "",
    styles?.width || styles?.height ? "is-resized" : "",
    frame.cropInFrame ? "is-cropped" : "",
    className || "",
  ]
    .filter(Boolean)
    .join(" ");
  const picture = (
    <img
      ref={showHandles ? imgRef : undefined}
      src={url}
      alt={alt}
      width={frame.cropInFrame ? undefined : intrinsicWidth}
      height={frame.cropInFrame ? undefined : intrinsicHeight}
      decoding="async"
      style={frame.imageStyle}
      draggable={false}
      onLoad={(event) => {
        if (isPreview || content?.intrinsicWidth) return;
        const img = event.currentTarget;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          onIntrinsicSize?.({ width: img.naturalWidth, height: img.naturalHeight });
        }
      }}
    />
  );
  const imgEl = frame.cropInFrame ? (
    <div style={{ aspectRatio: frame.frameRatio, width: "100%", overflow: "hidden" }}>
      {picture}
    </div>
  ) : (
    picture
  );

  const linkHref =
    linkDestination === "custom" && href
      ? href
      : linkDestination === "media"
        ? url
        : undefined;

  const contentEl = linkHref ? (
    <a href={linkHref} target={linkTarget} rel={rel} title={title}>
      {imgEl}
    </a>
  ) : (
    imgEl
  );

  return (
    <figure
      className={wrapperClasses}
      style={{
        padding: styles?.padding,
        margin: styles?.margin,
        position: "relative",
        ...(frame.cropInFrame
          ? { width: styles?.width ?? "100%", maxWidth: styles?.maxWidth ?? "100%" }
          : {}),
      }}
    >
      {contentEl}
      {caption ? <figcaption className="wp-element-caption">{caption}</figcaption> : null}

      {showHandles && (
        <>
          {(Object.entries(HANDLE_POSITIONS) as Array<[keyof typeof HANDLE_POSITIONS, typeof HANDLE_POSITIONS[keyof typeof HANDLE_POSITIONS]]>).map(
            ([corner, position]) => (
              <div
                key={corner}
                role="button"
                tabIndex={0}
                aria-label="Resize image"
                title="Drag corner to resize. Arrow keys adjust width."
                onMouseDown={createHandleMouseDown(corner)}
                onKeyDown={(event) => handleResizeKeyDown(corner, event)}
                className="npb-image-resize-handle"
                data-corner={corner}
                style={{
                  ...position,
                  bottom: caption ? 28 : position.bottom,
                }}
              />
            ),
          )}
        </>
      )}
    </figure>
  );
}

// ============================================================================
// INTERACTIVE WRAPPER (hooks for resize)
// ============================================================================

type ImageBlockViewProps = {
  content: ImageContent;
  styles?: React.CSSProperties;
  setStyles: (next: React.CSSProperties | undefined) => void;
  isPreview?: boolean;
  isSelected?: boolean;
  isEditing?: boolean;
};

function ImageBlockView({
  content,
  styles,
  setStyles,
  setContent,
  isPreview,
  isSelected,
  isEditing,
}: ImageBlockViewProps & {
  setContent: (next: ImageContent | ((prev: ImageContent) => ImageContent)) => void;
}): JSX.Element | null {
  const handleStylesChange = useCallback(
    (updates: Partial<React.CSSProperties>) => {
      setStyles({ ...styles, ...updates });
    },
    [setStyles, styles],
  );

  return (
    <ImageRenderer
      content={content}
      styles={styles}
      isEditing={Boolean(isEditing && !isPreview)}
      isSelected={isSelected}
      isPreview={isPreview}
      onStylesChange={handleStylesChange}
      onIntrinsicSize={({ width, height }) => {
        setContent((prev) =>
          prev.intrinsicWidth
            ? prev
            : { ...prev, intrinsicWidth: String(width), intrinsicHeight: String(height) },
        );
      }}
    />
  );
}

// ============================================================================
// BLOCK DEFINITION
// ============================================================================

const ImageBlock = createBlockDefinition<ImageContent>({
  ...catalogMeta("core/image"),
  icon: ImageIcon,
  defaultContent: IMAGE_DEFAULT_CONTENT,
  settings: ImageSettings,
  hasSettings: true,
  canEditOnCanvas: true,
  render: ({ content, styles, setStyles, setContent, isPreview, isSelected, isEditing }) => (
    <ImageBlockView
      content={content}
      styles={styles}
      setStyles={setStyles}
      setContent={setContent}
      isPreview={isPreview}
      isSelected={isSelected}
      isEditing={isEditing}
    />
  ),
});

export default ImageBlock;
