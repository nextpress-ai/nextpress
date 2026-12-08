import React, { isValidElement, ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, Trash2, GripVertical, Pencil, Check, UnfoldHorizontal, FoldHorizontal } from 'lucide-react';
import type { BlockConfig } from '@shared/schema-types';
import { blockRegistry } from './blocks';
import { Droppable, Draggable, DropLine, DropPlaceholder } from '@/lib/dnd';
import { useBlockActions } from './BlockActionsContext';
import { resolveTokenMap, generateBlockModifierCSS } from '@/lib/tailwind-tokens';
import { generateBlockAnimationCSS, getEntryAnimationAttributes } from '@/lib/animation-presets';
import {
  clearEntryAnimationPreview,
  useBlockEntryAnimationPreview,
} from '@/lib/entry-animation-preview-store';
import {
  stripBlockContainerPlacementStyles,
  getBlockSiblingFlexItemStyles,
  getBlockStackLayerWrapperStyles,
  getOverlayChildItemStyles,
  isOverlayFillBehind,
  readContainerLayoutFromBlock,
  getContainerSiblingStackDirection,
  getContainerChildrenStackStyle,
  hasContainerShellSizing,
  stackNeedsVerticalPlacementRoom,
} from "@shared/block-container-placement";
import { getHorizontalFlexChildStyles } from "@shared/container-child-flex";
import { readOverlayFit } from "@shared/overlay-stack-fit";
import { blockExtraCss } from "@shared/block-extra-css";
import { readScreenShow, screenShowClass } from "@shared/screen-show";
import { resolveSpacingSides, spacingOverlayLength, hasNonZeroSpacing } from '@/lib/resolve-spacing-sides';
import { resolveFormFieldModifierSelector } from "@shared/form-field-block-styles";
import { resolveButtonBlockModifierSelector } from "@shared/button-block-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  extractIconReferenceFromBlockContent,
  formatIconReferenceLabel,
} from '@/lib/icon-indexes';
import {
  NPB_BLOCK_TOOLBAR_LABEL_MAX_CHARS,
  NPB_ICON_REFERENCE_ROW_MAX_CHARS,
  truncateWithEllipsis,
} from '@/lib/truncate-with-ellipsis';
import { headerFloatWrapperStyles, headerOverlayPaintStyles } from '@shared/header-model';
import { usePageColumnInset } from '@shared/page-column-context';
import { useCanvasBlockToolbar } from './use-canvas-block-toolbar';
import { useDocsFrame } from './docs-mode/docs-frame-context';
import { docsBlockLabel } from './docs-mode/docs-block-labels';
import { AskAiButton } from './assistant/ask-ai-button';
import { findBlockEntry } from '@shared/block-catalog';
import {
  type CanvasChromeMode,
  defaultCanvasChromeMode,
  getCanvasChromeFrameStyle,
  getCanvasChromeInnerStyle,
  getCanvasChromeSlotStyle,
  readCanvasChromeAlign,
} from './canvas-block-chrome';

/** Ring fade and entry preview both use `animation`; keep preview on an inner wrapper. */
function isEntryPreviewAnimationEnd(
  event: React.AnimationEvent<HTMLElement>,
  animName: string,
): boolean {
  if (event.target !== event.currentTarget) return false;
  const ended = event.animationName;
  return ended === animName || ended.endsWith(animName);
}

export function ContainerChildren({
  block,
  isPreview,
  onBlockChange,
  stackClassName,
  overlay = false,
  itemStyle,
  stackLayout = 'container',
}: {
  block: BlockConfig;
  isPreview: boolean;
  onBlockChange?: (updated: BlockConfig) => void;
  /** Applied to the flex/grid stack that directly wraps children (e.g. wp-block-container__inner). */
  stackClassName?: string;
  /** AB stack: children share one grid cell; child order + stackLayer decide paint order. */
  overlay?: boolean;
  /** Extra wrapper style per child (page shell bleed vs content column). */
  itemStyle?: (child: BlockConfig) => React.CSSProperties;
  /**
   * Who lays the children out. `container` (the default): the block's own layout settings, written
   * inline. `document`: plain document flow, full width, spacing collapsing as text does (the
   * published docs column). `class`: the stack's class alone (Grid), as on the published page,
   * where an inline layout would override the block's own CSS (its "stretch", for one).
   */
  stackLayout?: 'container' | 'document' | 'class';
}) {
  const children = Array.isArray(block.children) ? block.children : [];
  const isContainer = !!blockRegistry[block.name]?.isContainer;
  const actions = useBlockActions();
  const frame = useDocsFrame();
  if (!isContainer) return null;
  // In the docs editor the page shell and the docs shell hold only the frame's own blocks, so nothing is dropped into them.
  const holdsFrameOnly = Boolean(frame?.isFrameBlock(block.name)) && !frame?.takesBlocks(block.name);

  const layout = readContainerLayoutFromBlock({ styles: block.styles, content: block.content as Record<string, unknown> });
  const siblingStackDirection = getContainerSiblingStackDirection(layout);
  const ownLayout = stackLayout !== 'container';
  const isHorizontal = !overlay && !ownLayout && siblingStackDirection === 'row';
  const dropDirection = isHorizontal ? 'horizontal' : 'vertical';
  const overlayFit = overlay ? readOverlayFit(children) : null;
  const childrenStackStyle: React.CSSProperties = stackLayout === 'document'
    ? { display: 'block' }
    : stackLayout === 'class'
    ? {}
    : overlay
    ? {
        display: 'grid',
        width: '100%',
        minWidth: 0,
        // Same as the published stack: a sized stack's shared cell fills it (stack-shell-styles.ts).
        ...(hasContainerShellSizing(block.styles) ? { flex: 1, minHeight: 0, alignSelf: 'stretch' as const } : {}),
        ...(overlayFit?.hugs ? { justifyContent: overlayFit.justifyContent } : {}),
      }
    : getContainerChildrenStackStyle(layout, {
        shellStyles: block.styles,
        children,
      });

  const childWrapperStyles = (child: BlockConfig): React.CSSProperties => ownLayout ? (itemStyle ? itemStyle(child) : {}) : ({
    ...(overlay
      ? {
          ...getOverlayChildItemStyles(child.styles, {
            heldToBase: overlayFit?.hugs === true && child !== children[0],
            fillsBehind: isOverlayFillBehind(child),
          }),
          ...getBlockStackLayerWrapperStyles(child),
          ...headerOverlayPaintStyles(child),
        }
      : {
          ...getHorizontalFlexChildStyles({
            isHorizontal,
            childStyles: child.styles,
            blockName: child.name,
            shrink: child.settings?.stackShrink === true,
          }),
          ...getBlockSiblingFlexItemStyles(child.styles, siblingStackDirection),
          ...getBlockStackLayerWrapperStyles(child),
        }),
    ...headerFloatWrapperStyles(child),
    ...(itemStyle ? itemStyle(child) : {}),
  });
  const needsEmptyDropMinHeight =
    !isPreview &&
    children.length === 0 &&
    !hasContainerShellSizing(block.styles) &&
    !stackNeedsVerticalPlacementRoom(children);

  if (import.meta.env.DEBUG_BUILDER) {
    console.debug(
      'Rendering children for container block in preview mode:',
      block.id,
      'Children:',
      children,
      'Display:',
      layout.display,
    );
  }
  if (isPreview) {
    return (
      <div
        data-container-children="true"
        className={stackClassName}
        style={childrenStackStyle}
      >
        {children.map((child) => (
          <div
            key={child.id}
            style={childWrapperStyles(child)}
          >
            <BlockRenderer
              block={child}
              isSelected={actions?.selectedBlockId === child.id}
              isPreview={true}
              onDuplicate={() => actions?.onDuplicate(child.id)}
              onDelete={() => actions?.onDelete(child.id)}
              onBlockChange={onBlockChange}
            />
          </div>
        ))}
      </div>
    );
  }
  // The docs editor reads like a document: a thin line marks where the drop lands and nothing moves.
  const docsDrop = Boolean(frame) && !holdsFrameOnly;
  const lineEdges = isHorizontal ? { before: 'left', after: 'right' } as const : { before: 'top', after: 'bottom' } as const;
  return (
    <Droppable droppableId={block.id} direction={dropDirection as any} isDropDisabled={holdsFrameOnly}>
      {(provided, snapshot) => {
        const showDropChrome =
          !holdsFrameOnly && (children.length === 0 || (snapshot.isDraggingOver && !docsDrop));
        const lineAt = (childIndex: number): 'before' | 'after' | null => {
          if (!docsDrop || !snapshot.isDraggingOver) return null;
          if (snapshot.placeholderIndex === childIndex) return 'before';
          return childIndex === children.length - 1 && snapshot.placeholderIndex === children.length ? 'after' : null;
        };
        return (
        <div
          ref={provided.innerRef}
          {...provided.droppableProps}
          data-container-children="true"
          className={[stackClassName, 'npb-drop-target'].filter(Boolean).join(' ')}
          style={{
            ...childrenStackStyle,
            ...(needsEmptyDropMinHeight ? { minHeight: "60px" } : {}),
            minWidth: 0,
            width: "100%",
            outline: showDropChrome
              ? snapshot.isDraggingOver
                ? "2px solid var(--npb-focus, #3b82f6)"
                : "2px dashed var(--npb-border-default, #e2e8f0)"
              : undefined,
            outlineOffset: showDropChrome ? "-1px" : undefined,
            borderRadius: showDropChrome ? "4px" : undefined,
            background: snapshot.isDraggingOver && !docsDrop
              ? "rgba(59,130,246,0.06)"
              : undefined,
          }}>
          {children.length > 0 ? (
            children.map((child: BlockConfig, childIndex: number) => (
              <React.Fragment key={child.id}>
              {!docsDrop && snapshot.placeholderIndex === childIndex && <DropPlaceholder />}
              <Draggable
                draggableId={child.id}
                index={childIndex}
                isDragDisabled={Boolean(frame?.isFrameBlock(child.name) || frame?.isFixed(child.name))}>
                {(dragProvided, dragSnapshot) => (
                  <div
                    ref={dragProvided.innerRef}
                    {...dragProvided.draggableProps}
                    className={`relative group ${dragSnapshot.isDragging ? 'opacity-50' : ''}`}
                    style={{
                      ...dragProvided.draggableProps.style,
                      ...childWrapperStyles(child),
                    }}
                  >
                    <BlockRenderer
                      block={child}
                      isSelected={actions?.selectedBlockId === child.id}
                      isPreview={false}
                      onDuplicate={() => actions?.onDuplicate(child.id)}
                      onDelete={() => actions?.onDelete(child.id)}
                      dragHandleProps={dragProvided.dragHandleProps}
                      onBlockChange={onBlockChange}
                    />
                    {lineAt(childIndex) ? <DropLine edge={lineEdges[lineAt(childIndex) ?? 'before']} /> : null}
                  </div>
                )}
              </Draggable>
              </React.Fragment>
            ))
          ) : (
            <div className="text-center text-npb-text-muted p-8">
              <small>
                {docsDrop && frame?.takesBlocks(block.name)
                  ? 'This page is empty. Drag a block here, or click one in the Blocks tab.'
                  : 'Drag blocks here'}
              </small>
            </div>
          )}
          {!docsDrop && children.length > 0 && snapshot.placeholderIndex === children.length && <DropPlaceholder />}
          {provided.placeholder}
        </div>
        );
      }}
    </Droppable>
  );
}

// Ensure consistent detection across module boundaries
ContainerChildren.displayName = 'ContainerChildren';

function containsContainerChildren(node: ReactNode): boolean {
  if (!node) return false;
  if (Array.isArray(node)) {
    return node.some(containsContainerChildren);
  }
  if (isValidElement(node)) {
    const type: any = (node as any).type;
    if (
      type === ContainerChildren ||
      type?.displayName === 'ContainerChildren' ||
      type?.name === 'ContainerChildren'
    ) {
      return true;
    }
    const { children } = (node.props || {}) as any;
    if (children == null) return false;
    return containsContainerChildren(children);
  }
  return false;
}

interface BlockRendererProps {
  block: BlockConfig;
  isSelected: boolean;
  isPreview: boolean;
  onDuplicate: () => void;
  onDelete: () => void;
  hoverHighlight?: 'padding' | 'margin' | null;
  dragHandleProps?: any;
  onBlockChange?: (updated: BlockConfig) => void;
}

/** Shared block label + actions row for editor chrome (positioning via className on the wrapper). */
function BlockEditorToolbarPanel({
  label,
  labelTooltip,
  dragHandleProps,
  isEditing,
  onStartEditing,
  onStopEditing,
  onDuplicate,
  onDelete,
  className,
  open,
  engageHandlers,
  chromeMode,
  onToggleChromeMode,
  blockId,
  askAiLabel,
}: {
  label: string;
  /** Full toolbar string when `label` is JS-truncated (block name, icon ref, etc.). */
  labelTooltip?: string;
  dragHandleProps?: BlockRendererProps["dragHandleProps"];
  isEditing?: boolean;
  onStartEditing?: () => void;
  onStopEditing?: () => void;
  /** Absent for a block that stays where the frame puts it (a post's title, subtitle and cover). */
  onDuplicate?: () => void;
  onDelete?: () => void;
  className?: string;
  open: boolean;
  engageHandlers: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
  };
  chromeMode: CanvasChromeMode;
  /** Absent where blocks always fill their slot (the docs editor), so the toggle isn't offered. */
  onToggleChromeMode?: () => void;
  blockId: string;
  askAiLabel: string;
}) {
  const labelClass =
    'block min-w-0 flex-1 px-2 text-left text-xs text-npb-text-secondary';

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={`min-w-0 max-w-full ${className ?? ''}`}
        data-open={open ? 'true' : 'false'}
        inert={!open}
        onMouseEnter={engageHandlers.onMouseEnter}
        onMouseLeave={engageHandlers.onMouseLeave}
      >
        {labelTooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={`${labelClass} cursor-default`} title={labelTooltip}>
                {label}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-xs break-all">
              {labelTooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className={labelClass} title={label}>
            {label}
          </span>
        )}
        {isEditing ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title="Done editing (Esc)"
                aria-label="Done editing"
                onClick={(e) => {
                  e.stopPropagation();
                  onStopEditing?.();
                }}
                className="h-6 px-1.5 text-xs text-emerald-600 hover:text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 flex items-center gap-1 font-medium">
                <Check className="w-3.5 h-3.5" />
                Done
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Finish editing (Esc)</TooltipContent>
          </Tooltip>
        ) : (
          <>
            {onStartEditing ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title="Edit block (Enter or double-click)"
                    aria-label="Edit block"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartEditing();
                    }}
                    className="h-6 w-6 p-0 text-npb-text-secondary hover:text-npb-text-primary">
                    <Pencil className="w-3 h-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Edit block (Enter or double-click)</TooltipContent>
              </Tooltip>
            ) : null}
            {dragHandleProps && (
              <Button
                {...dragHandleProps}
                type="button"
                variant="ghost"
                size="sm"
                title="Drag to reorder block"
                aria-label="Drag to reorder block"
                className="h-6 w-6 p-0 cursor-grab active:cursor-grabbing">
                <GripVertical className="w-3 h-3" />
              </Button>
            )}
          </>
        )}
        {onToggleChromeMode ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={chromeMode === "hug" ? "Span full width" : "Hug content"}
                aria-label={chromeMode === "hug" ? "Span full width" : "Hug content"}
                aria-pressed={chromeMode === "span"}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleChromeMode();
                }}
                className="h-6 w-6 p-0 text-npb-text-secondary hover:text-npb-text-primary">
                {chromeMode === "hug" ? (
                  <UnfoldHorizontal className="w-3 h-3" />
                ) : (
                  <FoldHorizontal className="w-3 h-3" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {chromeMode === "hug" ? "Span full width" : "Hug content"}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {!isEditing ? <AskAiButton blockId={blockId} blockLabel={askAiLabel} /> : null}
        {onDuplicate ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                title="Duplicate block"
                aria-label="Duplicate block"
                onClick={(e) => {
                  e.stopPropagation();
                  onDuplicate();
                }}
                className="h-6 w-6 p-0">
                <Copy className="w-3 h-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Duplicate block</TooltipContent>
          </Tooltip>
        ) : null}
        {onDelete ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                title="Delete block"
                aria-label="Delete block"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete();
                }}
                className="h-6 w-6 p-0 text-red-600 hover:text-red-700">
                <Trash2 className="w-3 h-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Delete block</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </TooltipProvider>
  );
}

export default function BlockRenderer({
  block,
  isSelected,
  isPreview,
  onDuplicate,
  onDelete,
  hoverHighlight = null,
  dragHandleProps,
  onBlockChange,
}: BlockRendererProps) {
  const actions = useBlockActions();
  const inPageColumn = usePageColumnInset() != null;
  const docsFrame = useDocsFrame();
  // The docs frame is drawn as visitors see it: no toolbar, pick, ring or drag on its blocks.
  const isFrameBlock = Boolean(docsFrame?.isFrameBlock(block.name));
  const def = blockRegistry[block.name];
  const canEditOnCanvas = Boolean(def?.canEditOnCanvas);
  const effectiveSelected = !isFrameBlock && (isSelected || actions?.selectedBlockId === block.id);
  const isEditing = !isPreview && !isFrameBlock && canEditOnCanvas && actions?.editingBlockId === block.id;
  const [editorChromeMode, setEditorChromeMode] = useState<CanvasChromeMode>(() =>
    inPageColumn && block.name === "core/paragraph" ? "span" : defaultCanvasChromeMode(block.name),
  );
  // A docs page is a document: every block fills the column, as on the published page.
  const chromeMode: CanvasChromeMode =
    isPreview || docsFrame || (inPageColumn && block.name === "core/paragraph") ? "span" : editorChromeMode;
  const chromeAlign = readCanvasChromeAlign({
    styles: block.styles,
    content:
      block.content && typeof block.content === "object" ? block.content : undefined,
  });
  const chromeSlotStyle = getCanvasChromeSlotStyle({ mode: chromeMode, align: chromeAlign });
  const chromeFrameStyle = getCanvasChromeFrameStyle({ mode: chromeMode });
  const {
    toolbarOpen,
    paintToolbar,
    blockHoverHandlers,
    toolbarEngageHandlers,
    onBlockInteract,
  } = useCanvasBlockToolbar({
    enabled: !isPreview && !isFrameBlock,
    isSelected: effectiveSelected,
  });

  const effectiveHoverHighlight = effectiveSelected
    ? (hoverHighlight ?? actions?.hoverHighlight ?? null)
    : null;

  const paddingSides = resolveSpacingSides({ styles: block.styles as Record<string, unknown> | undefined, prefix: 'padding' });
  const marginSides = resolveSpacingSides({ styles: block.styles as Record<string, unknown> | undefined, prefix: 'margin' });
  const { top: pTop, right: pRight, bottom: pBottom, left: pLeft } = paddingSides;
  const showPaddingHighlight =
    effectiveHoverHighlight === 'padding' && hasNonZeroSpacing(paddingSides);
  const showMarginHighlight = effectiveHoverHighlight === 'margin';

  // Resolve tokenMap to inline styles + modifier CSS
  const tokenResolution = block.other?.tokenMap
    ? resolveTokenMap(block.other.tokenMap, block.other?.units || {})
    : null;

  // Placement meta belongs on sibling flex wrapper — strip before styling block markup
  const mergedStyles: React.CSSProperties = stripBlockContainerPlacementStyles({
    ...block.styles,
    ...(tokenResolution?.style || {}),
  });
  const chromeInnerStyle = getCanvasChromeInnerStyle({
    mode: chromeMode,
    explicitWidth: mergedStyles.width,
    isPreview,
  });

  // Create a patched block with token-resolved styles for the component
  const patchedBlock: typeof block = {
    ...block,
    styles: mergedStyles,
  };

  // Generate modifier CSS (hover states, responsive) from token system
  const modifierCSS = tokenResolution?.modifierEntries?.length
    ? generateBlockModifierCSS(block.id, tokenResolution.modifierEntries, {
        selector:
          resolveButtonBlockModifierSelector(block) ??
          resolveFormFieldModifierSelector(block),
      })
    : "";

  // Generate animation CSS (hover/loop animations)
  const animationCSS = block.other?.animation
    ? generateBlockAnimationCSS(block.id, block.other.animation, {
        scopeLoopAfterEntry: isPreview && !!block.other.animation.entry,
      })
    : "";

  const entryAnimationAttributes =
    isPreview && block.other?.animation?.entry
      ? getEntryAnimationAttributes(block.other.animation.entry)
      : {};

  const entryPreview = useBlockEntryAnimationPreview(block.id);
  const entryPreviewClassName =
    !isPreview && entryPreview
      ? `animate__animated animate__${entryPreview.animName}`
      : "";

  // Combined CSS to inject
  const injectedCSS = [modifierCSS, animationCSS, blockExtraCss(block)].filter(Boolean).join("\n");

  const renderContent = () => {
    if (import.meta.env.DEBUG_BUILDER) {
      console.debug('Rendering block:', block.name);
    }
    const def = blockRegistry[block.name];

    // New component pattern (preferred)
    if (def?.component) {
      const BlockComponent = def.component;
      return (
        <BlockComponent
          value={patchedBlock}
          onChange={(updated) => {
            onBlockChange?.(updated);
          }}
          onNestedBlockChange={onBlockChange}
          isPreview={isPreview}
          isSelected={effectiveSelected}
          isEditing={isEditing}
        />
      );
    }



    // Fallback
    return (
      <div
        style={mergedStyles}
        className="p-4 border border-dashed border-npb-border-strong rounded-[var(--npb-radius-surface)]">
        <div className="text-center text-npb-text-muted">
          {blockRegistry[block.name]?.label || block.name} block
          <br />
          <small>Not implemented yet</small>
        </div>
      </div>
    );
  };

  const isContainer = !!def?.isContainer;
  const contentEl = renderContent();
  const childrenHandledInRenderer =
    !!def?.handlesOwnChildren || containsContainerChildren(contentEl);

  /**
   * Container blocks nest other blocks inside this wrapper. Full-wrapper mouseenter/leave
   * stays “inside” while the pointer is over any descendant, so the toolbar never clears
   * when editing inner blocks. Use a top strip only for hover detection; non-containers keep
   * hover-anywhere behavior.
   */
  const useTopToolbarHoverStrip = isContainer && !isPreview;
  const registryLabel = blockRegistry[block.name]?.label || block.name;
  const baseBlockLabel = docsFrame ? docsBlockLabel({ id: block.name, label: registryLabel }) : registryLabel;
  const iconRefForToolbar =
    block.name === 'core/icon' ? extractIconReferenceFromBlockContent(block.content) : null;
  const iconRefFullLabel =
    iconRefForToolbar !== null ? formatIconReferenceLabel(iconRefForToolbar) : null;
  const fullToolbarLabel =
    iconRefFullLabel !== null ? `${baseBlockLabel} · ${iconRefFullLabel}` : baseBlockLabel;
  const toolbarLabelWithShortIconRef =
    iconRefFullLabel !== null
      ? `${baseBlockLabel} · ${truncateWithEllipsis({
          text: iconRefFullLabel,
          maxChars: NPB_ICON_REFERENCE_ROW_MAX_CHARS,
        })}`
      : baseBlockLabel;
  const blockToolbarLabel = truncateWithEllipsis({
    text: toolbarLabelWithShortIconRef,
    maxChars: NPB_BLOCK_TOOLBAR_LABEL_MAX_CHARS,
  });
  const blockToolbarLabelTooltip =
    blockToolbarLabel !== fullToolbarLabel ? fullToolbarLabel : undefined;
  const toolbarPanelClass =
    'npb-canvas-toolbar flex min-w-0 max-w-full items-center gap-1 p-1';

  const registerBlockHover = () => {
    actions?.onHoverBlock?.(block.id);
  };

  const clearBlockHover = () => {
    if (actions?.hoveredBlockId === block.id) {
      actions?.onHoverBlock?.(null);
    }
  };

  const listenForHover = !isPreview && effectiveSelected;
  const pointerHoverHandlers = {
    onMouseEnter: (event: React.MouseEvent) => {
      event.stopPropagation();
      if (!listenForHover) return;
      registerBlockHover();
      blockHoverHandlers.onMouseEnter();
    },
    onMouseLeave: (event: React.MouseEvent) => {
      event.stopPropagation();
      if (!listenForHover) return;
      clearBlockHover();
      blockHoverHandlers.onMouseLeave();
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (!listenForHover) return;
      blockHoverHandlers.onPointerMove(event);
    },
  };

  const showEditingChrome = !isPreview && isEditing;
  const showSelectedChrome = !isPreview && effectiveSelected && !showEditingChrome;

  const isPageShellGuide = !isPreview && !isFrameBlock && block.name === "core/page-shell";
  const pageShellStretch = isPageShellGuide ? "flex min-h-full flex-1 flex-col" : "";
  const blockChromeClasses = [
    `block-${block.id}`,
    screenShowClass(readScreenShow(typeof block.other?.showOn === "string" ? block.other.showOn : undefined)),
    showSelectedChrome ? 'npb-canvas-block-selected' : '',
    showEditingChrome ? 'npb-canvas-block-editing' : '',
    isPageShellGuide ? "npb-page-shell-guide" : "",
    pageShellStretch,
    'relative',
  ]
    .filter(Boolean)
    .join(' ');

  const selectThisBlock = (event: React.MouseEvent) => {
    if (isPreview || isFrameBlock) return;
    event.stopPropagation();
    onBlockInteract();
    actions?.onSelect(block.id);
  };
  const editThisBlock = (event: React.MouseEvent) => {
    if (isPreview || isFrameBlock || !canEditOnCanvas) return;
    event.stopPropagation();
    actions?.onStartEditing?.(block.id);
  };

  // A fixed block (a post's title, subtitle, cover) is typed in where it is: never moved, copied or deleted.
  const isFixedBlock = Boolean(docsFrame?.isFixed(block.name));
  const toolbarPanelProps = {
    label: blockToolbarLabel,
    labelTooltip: blockToolbarLabelTooltip,
    dragHandleProps: isFixedBlock ? undefined : dragHandleProps,
    isEditing,
    onStartEditing: canEditOnCanvas ? () => actions?.onStartEditing?.(block.id) : undefined,
    onStopEditing: canEditOnCanvas ? () => actions?.onStopEditing?.() : undefined,
    onDuplicate: isFixedBlock ? undefined : onDuplicate,
    onDelete: isFixedBlock ? undefined : onDelete,
    open: toolbarOpen,
    engageHandlers: toolbarEngageHandlers,
    chromeMode,
    onToggleChromeMode: docsFrame
      ? undefined
      : () => setEditorChromeMode((mode) => (mode === "hug" ? "span" : "hug")),
    blockId: block.id,
    askAiLabel: block.label || findBlockEntry(block.name)?.label || block.name,
  };

  return (
    <div
      className={`relative group ${pageShellStretch}`}
      {...(isPreview || !listenForHover || useTopToolbarHoverStrip
        ? {}
        : pointerHoverHandlers)}
      onClick={isPageShellGuide ? selectThisBlock : undefined}
      onDoubleClick={isPageShellGuide ? editThisBlock : undefined}>
      <div className={pageShellStretch} style={chromeSlotStyle}>
        <div
          className={`relative ${pageShellStretch}`}
          data-span={chromeMode === "span" ? "true" : "false"}
          style={
            isPageShellGuide
              ? { ...chromeFrameStyle, display: "flex", flexDirection: "column", flex: 1, minHeight: "100%" }
              : chromeFrameStyle
          }
          onClick={isPageShellGuide ? undefined : selectThisBlock}
          onDoubleClick={isPageShellGuide ? undefined : editThisBlock}
        >
          {!isPreview && !useTopToolbarHoverStrip && paintToolbar && (
            <BlockEditorToolbarPanel
              {...toolbarPanelProps}
              className={`absolute top-0 left-0 right-0 npb-canvas-toolbar-layer ${toolbarPanelClass}`}
            />
          )}
          {!isPreview && useTopToolbarHoverStrip && paintToolbar && (
            <div
              className="absolute top-0 left-0 right-0 npb-canvas-toolbar-layer flex flex-col"
              {...pointerHoverHandlers}>
              <BlockEditorToolbarPanel
                {...toolbarPanelProps}
                className={toolbarPanelClass}
              />
            </div>
          )}

          <div className={`${!isPreview && !isFrameBlock ? "cursor-pointer" : ""} ${pageShellStretch}`}>
            <div
              data-block-id={block.id}
              data-chrome={!isPreview && showSelectedChrome && toolbarOpen ? 'true' : 'false'}
              className={blockChromeClasses}
              style={{
                width: '100%',
                minWidth: 0,
                boxSizing: 'border-box',
              }}
              {...entryAnimationAttributes}
            >
            {showPaddingHighlight ? (
              <>
                <div
                  className="absolute left-0 right-0 pointer-events-none z-20"
                  style={{
                    top: 0,
                    height: spacingOverlayLength(pTop),
                    background: 'rgba(34,197,94,0.15)',
                  }}
                />
                <div
                  className="absolute left-0 right-0 pointer-events-none z-20"
                  style={{
                    bottom: 0,
                    height: spacingOverlayLength(pBottom),
                    background: 'rgba(34,197,94,0.15)',
                  }}
                />
                <div
                  className="absolute top-0 bottom-0 pointer-events-none z-20"
                  style={{
                    left: 0,
                    width: spacingOverlayLength(pLeft),
                    background: 'rgba(34,197,94,0.15)',
                  }}
                />
                <div
                  className="absolute top-0 bottom-0 pointer-events-none z-20"
                  style={{
                    right: 0,
                    width: spacingOverlayLength(pRight),
                    background: 'rgba(34,197,94,0.15)',
                  }}
                />
              </>
            ) : null}
            {showMarginHighlight ? (
              <div
                className="pointer-events-none absolute inset-0 z-20"
                style={{
                  outline: '2px dashed rgba(59,130,246,0.6)',
                  outlineOffset: 0,
                }}
              />
            ) : null}
            {isPageShellGuide ? (
              <>
                <div className="npb-page-shell-ring" aria-hidden="true" />
                <div className="npb-page-shell-edges" aria-hidden="true">
                  <span className="npb-page-shell-edge is-top" />
                  <span className="npb-page-shell-edge is-right" />
                  <span className="npb-page-shell-edge is-bottom" />
                  <span className="npb-page-shell-edge is-left" />
                </div>
              </>
            ) : null}
            <div
              className={[entryPreviewClassName, pageShellStretch].filter(Boolean).join(" ") || undefined}
              style={{
                ...chromeInnerStyle,
                ...(entryPreview
                  ? {
                      ['--animate-duration' as string]: `${entryPreview.durationMs}ms`,
                      animationDelay:
                        entryPreview.delayMs > 0 ? `${entryPreview.delayMs}ms` : undefined,
                    }
                  : {}),
              }}
              onAnimationEnd={
                entryPreview
                  ? (event) => {
                      if (!isEntryPreviewAnimationEnd(event, entryPreview.animName)) return;
                      clearEntryAnimationPreview(entryPreview.token);
                    }
                  : undefined
              }
            >
              {contentEl}
            </div>
          </div>
          </div>
        </div>
      </div>
      {injectedCSS && <style dangerouslySetInnerHTML={{ __html: injectedCSS }} />}
      {isContainer && !childrenHandledInRenderer && (
        <ContainerChildren
          block={block}
          isPreview={isPreview}
          onBlockChange={onBlockChange}
        />
      )}
    </div>
  );
}
