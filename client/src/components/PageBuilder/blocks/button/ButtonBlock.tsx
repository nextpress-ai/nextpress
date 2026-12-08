import React from "react";
import type { BlockConfig, BlockContent } from "@shared/schema-types";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { SettingsLabel } from '../../shared';
import { MousePointer, Type, Smile, X } from "lucide-react";
import { createBlockDefinition } from "../createBlockDefinition";
import { BlockShell } from "../shared/block-shell";
import { InlineTextEditor } from "../shared/inline-text-editor";
import { useSettingsState } from "../useSettingsState";
import { getBlockStateAccessor, useBlockAccessor } from "../blockStateRegistry";
import { LinkTargetChips } from "../shared/link-settings";
import { IconRenderer } from "../shared/IconRenderer";
import { IconPickerButton } from "../../IconPicker/IconPickerButton";
import { formatIconReferenceLabel, type IconReference } from "@/lib/icon-indexes";
import { PopupLinkPicker } from "../../popup-links";
import {
  NPB_ICON_REFERENCE_ROW_MAX_CHARS,
  truncateWithEllipsis,
} from "@/lib/truncate-with-ellipsis";
import { splitButtonBlockStyles, mapButtonTextAlignToJustifyContent } from "@shared/button-block-styles";
import { BUTTON_ICON_SIZE_PRESETS, DEFAULT_BUTTON_ICON_SIZE } from "@shared/dimension-presets";
import { DimensionPresetField } from "../../dimension-preset-field";
import { BUTTON_DEFAULT_CONTENT } from "@shared/block-catalog/text-blocks";
import { catalogMeta } from "../catalog-meta";
import { SettingsChipGroup } from "../../settings-chip-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

// ============================================================================
// TYPES
// ============================================================================

type ButtonContent = BlockContent & {
  url?: string;
  linkTarget?: '_self' | '_blank';
  target?: string;
  rel?: string;
  title?: string;
  className?: string;
  // Icon support
  icon?: IconReference;
  iconPosition?: 'left' | 'right';
  iconOnly?: boolean;
  /** CSS size of the icon, e.g. `20px` or `1.2em`. Older buttons use the icon's own size (16px). */
  iconSize?: string;
  /** `submit`: inside a Form block this button sends the form instead of following a link. */
  action?: 'link' | 'submit';
};

const DEFAULT_CONTENT: ButtonContent = BUTTON_DEFAULT_CONTENT;

// ============================================================================
// RENDERER
// ============================================================================

interface ButtonRendererProps {
  content: ButtonContent;
  styles?: React.CSSProperties;
  isPreview?: boolean;
  isEditing?: boolean;
  onUpdateContent?: (updates: Partial<ButtonContent>) => void;
  blockId?: string;
}

/** Icon-only hides the label; screen readers need aria-label from title or the hidden text. */
function iconOnlyAriaLabel({
  iconOnly,
  title,
  text,
}: {
  iconOnly: boolean;
  title: string | undefined;
  text: string;
}): string | undefined {
  if (!iconOnly) return undefined;
  const accessibleName = title?.trim() ?? "";
  if (accessibleName) return accessibleName;
  const buttonText = text.trim();
  return buttonText || undefined;
}

/** Walk registered ancestors via parentId until a form, or the chain ends. */
function isButtonInsideForm({ parentId }: { parentId: string | null }): boolean {
  let currentId: string | null = parentId;
  const seen = new Set<string>();
  while (currentId) {
    if (seen.has(currentId)) return false;
    seen.add(currentId);
    const ancestor = getBlockStateAccessor(currentId)?.getFullState();
    if (!ancestor) return false;
    if (ancestor.name === "core/form") return true;
    currentId = ancestor.parentId;
  }
  return false;
}

/** A link, or (for a form's send button, outside the editor) a real submit button with the same look. */
function ButtonElement({
  isSubmit,
  href,
  target,
  rel,
  ariaLabel,
  ...shared
}: {
  isSubmit: boolean;
  href?: string;
  target?: string;
  rel?: string;
  ariaLabel?: string;
  style: React.CSSProperties;
  className: string;
  children: React.ReactNode;
}) {
  if (isSubmit) return <button type="submit" aria-label={ariaLabel} {...shared} />;
  return <a href={href} target={target} rel={rel} aria-label={ariaLabel} {...shared} />;
}

function ButtonRenderer({
  content,
  styles,
  isPreview,
  isEditing,
  onUpdateContent,
  blockId,
}: ButtonRendererProps) {
  const textContent = content?.kind === 'text' ? content.value : '';
  const url = content?.url as string | undefined;
  const linkTarget = (content?.linkTarget as string | undefined) || (content?.target as string | undefined);
  const rel = content?.rel as string | undefined;
  const title = content?.title as string | undefined;
  const extraClass = (content?.className as string | undefined) || "";

  // Icon props
  const icon = content?.icon as IconReference | undefined;
  const iconPosition = content?.iconPosition || 'left';
  const iconOnly = content?.iconOnly || false;

  const { shellStyles, anchorStyles } = splitButtonBlockStyles(styles);

  const wrapperClass = extraClass || undefined;
  const anchorClass = [
    "wp-block-button__link",
    "wp-element-button",
    blockId ? `block-${blockId}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const iconElement = icon ? (
    <IconRenderer
      icon={icon}
      size={content?.iconSize?.trim() || icon.size || 16}
      color="currentColor"
      strokeWidth={icon.strokeWidth || 2}
      style={{ flexShrink: 0 }}
    />
  ) : null;

  const ariaLabel = iconOnlyAriaLabel({ iconOnly, title, text: textContent });

  const justifyFromTextAlign = mapButtonTextAlignToJustifyContent(
    (shellStyles.textAlign ?? styles?.textAlign) as React.CSSProperties["textAlign"],
  );
  const justifyContent =
    (styles?.justifyContent as React.CSSProperties["justifyContent"] | undefined) ??
    justifyFromTextAlign ??
    "center";
  const alignItems =
    (styles?.alignItems as React.CSSProperties["alignItems"] | undefined) ??
    "center";

  return (
    <BlockShell
      blockClass="wp-block-button"
      className={wrapperClass}
      style={shellStyles}
      role="presentation"
      onClick={(e) => (isPreview ? undefined : e.preventDefault())}
    >
      <ButtonElement
        isSubmit={content?.action === 'submit' && Boolean(isPreview)}
        href={url}
        target={linkTarget}
        rel={rel}
        ariaLabel={ariaLabel}
        style={{
          ...anchorStyles,
          display: "inline-flex",
          alignItems,
          justifyContent,
          gap: iconElement && !iconOnly ? "6px" : undefined,
        }}
        className={anchorClass}
      >
        {iconElement && iconPosition === 'left' && iconElement}
        {isEditing ? (
          <InlineTextEditor
            value={textContent}
            onChange={(value) =>
              onUpdateContent?.({ kind: 'text', value } as Partial<ButtonContent>)
            }
            style={{ color: 'inherit', fontSize: 'inherit', fontWeight: 'inherit' }}
            placeholder="Button text"
          />
        ) : (
          !iconOnly && textContent
        )}
        {iconElement && iconPosition === 'right' && iconElement}
      </ButtonElement>
    </BlockShell>
  );
}

// ============================================================================
// SETTINGS COMPONENT
// ============================================================================

interface ButtonSettingsProps {
  block: BlockConfig;
  onUpdate?: (updates: Partial<BlockConfig>) => void;
}

function ButtonSettings({ block, onUpdate }: ButtonSettingsProps) {
  const { content, updateContent } = useSettingsState<ButtonContent>({
    block,
    onUpdate,
    defaultContent: DEFAULT_CONTENT,
  });
  const buttonAccessor = useBlockAccessor(block.id);
  const parentId = buttonAccessor?.getFullState().parentId ?? block.parentId;
  const insideForm = isButtonInsideForm({ parentId });
  const isSubmit = content?.action === "submit";
  const disableSubmitSwitch = !insideForm && !isSubmit;

  const currentIcon = content?.icon as IconReference | undefined;
  const iconRefFullLabel = currentIcon ? formatIconReferenceLabel(currentIcon) : '';
  const iconRefDisplayLabel = currentIcon
    ? truncateWithEllipsis({
        text: iconRefFullLabel,
        maxChars: NPB_ICON_REFERENCE_ROW_MAX_CHARS,
      })
    : '';

  const handleIconSelect = (icon: IconReference) => {
    updateContent({ icon });
  };

  const handleRemoveIcon = () => {
    updateContent({ icon: undefined, iconOnly: false, iconPosition: undefined });
  };

  return (
    <div className="space-y-4">
      <CollapsibleCard title="Content" icon={Type} defaultOpen={true}>
        <div className="space-y-4">
          <div>
            <SettingsLabel htmlFor="button-text">Button Text</SettingsLabel>
            <Input
              id="button-text"
              value={content?.kind === 'text' ? content.value : ''}
              onChange={(e) => updateContent({ kind: 'text', value: e.target.value } as ButtonContent)}
              placeholder="Button text"
              className="mt-1 h-9"
            />
          </div>
          
          <div className="flex items-center justify-between gap-3">
            <SettingsLabel htmlFor="button-submits-form">Sends the form</SettingsLabel>
            <Switch
              id="button-submits-form"
              checked={isSubmit}
              disabled={disableSubmitSwitch}
              onCheckedChange={(checked) => updateContent({ action: checked ? 'submit' : 'link' })}
            />
          </div>
          {!insideForm ? (
            <p className="npb-settings-hint-muted text-xs">
              Place this button inside a form to send it.
            </p>
          ) : isSubmit ? (
            <p className="npb-settings-hint-muted -mt-2 text-xs">
              Inside a Form block, this button sends what visitors typed.
            </p>
          ) : null}
          {!isSubmit ? (
            <>
              <div>
                <SettingsLabel htmlFor="button-url">Link URL</SettingsLabel>
                <Input
                  id="button-url"
                  value={content?.url || ''}
                  onChange={(e) => updateContent({ url: e.target.value })}
                  placeholder="https://example.com"
                  className="mt-1 h-9"
                />
                <PopupLinkPicker id="button-popup" value={content?.url} onChange={(url) => updateContent({ url })} />
              </div>
              <LinkTargetChips
                value={content?.linkTarget}
                legacyTarget={content?.target}
                onChange={({ target }) => updateContent({ linkTarget: target, target: undefined })}
              />
            </>
          ) : null}
        </div>
      </CollapsibleCard>

      <CollapsibleCard title="Icon" icon={Smile} defaultOpen={!!currentIcon}>
        <div className="space-y-4">
          <div>
            <SettingsLabel>Button Icon</SettingsLabel>
            <div className="mt-1 flex min-w-0 items-center gap-2">
              {currentIcon ? (
                <>
                  <div className="npb-settings-well flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-npb-border-default bg-npb-surface-raised">
                    <IconRenderer icon={currentIcon} size={16} />
                  </div>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className="min-w-0 flex-1 cursor-default text-xs text-npb-text-muted"
                        title={iconRefFullLabel}>
                        {iconRefDisplayLabel}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-xs break-all">
                      {iconRefFullLabel}
                    </TooltipContent>
                  </Tooltip>
                  <button
                    type="button"
                    onClick={handleRemoveIcon}
                    className="shrink-0 rounded p-1 text-npb-text-muted hover:bg-npb-interactive-bg-hover hover:text-npb-text-secondary"
                    title="Remove icon"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </>
              ) : (
                <IconPickerButton
                  onSelect={handleIconSelect}
                  variant="outline"
                  size="sm"
                />
              )}
              {currentIcon && (
                <IconPickerButton
                  className="shrink-0"
                  currentIcon={currentIcon}
                  onSelect={handleIconSelect}
                  variant="ghost"
                  size="sm"
                />
              )}
            </div>
          </div>

          {currentIcon && (
            <>
              <DimensionPresetField
                label="Icon size"
                presets={BUTTON_ICON_SIZE_PRESETS}
                value={content?.iconSize ?? (currentIcon.size ? `${currentIcon.size}px` : DEFAULT_BUTTON_ICON_SIZE)}
                defaultValue={DEFAULT_BUTTON_ICON_SIZE}
                customPlaceholder="e.g. 18px or 1.2em"
                onChange={(next) => updateContent({ iconSize: next ?? DEFAULT_BUTTON_ICON_SIZE })}
              />
              <SettingsChipGroup
                label="Side"
                options={[
                  { value: "left", label: "Left" },
                  { value: "right", label: "Right" },
                ]}
                value={content?.iconPosition === "right" ? "right" : "left"}
                onChange={(value) => {
                  if (value === "left" || value === "right") {
                    updateContent({ iconPosition: value });
                  }
                }}
              />
              <SettingsChipGroup
                label="Show"
                options={[
                  { value: "with-text", label: "With text" },
                  { value: "icon-only", label: "Icon only" },
                ]}
                value={content?.iconOnly ? "icon-only" : "with-text"}
                onChange={(value) => updateContent({ iconOnly: value === "icon-only" })}
              />
              {content?.iconOnly ? (
                <div>
                  <SettingsLabel htmlFor="button-accessible-name">Accessible name</SettingsLabel>
                  <Input
                    id="button-accessible-name"
                    value={content?.title || ""}
                    onChange={(e) => updateContent({ title: e.target.value })}
                    placeholder="What this button does"
                    className="mt-1 h-9"
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      </CollapsibleCard>
    </div>
  );
}

// ============================================================================
// BLOCK DEFINITION
// ============================================================================

const ButtonBlock = createBlockDefinition<ButtonContent>({
  ...catalogMeta('core/button'),
  icon: MousePointer,
  defaultContent: DEFAULT_CONTENT,
  settings: ButtonSettings,
  hasSettings: true,
  canEditOnCanvas: true,
  render: ({ content, styles, isPreview, isEditing, setContent, value }) => (
    <ButtonRenderer
      content={content}
      styles={styles}
      isPreview={isPreview}
      isEditing={isEditing}
      onUpdateContent={(updates) => setContent((prev) => ({ ...prev, ...updates }) as ButtonContent)}
      blockId={value.id}
    />
  ),
});

export default ButtonBlock;
