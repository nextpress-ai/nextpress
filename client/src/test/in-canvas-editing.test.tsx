import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import BlockRenderer from "../components/PageBuilder/BlockRenderer";
import { BlockActionsProvider } from "../components/PageBuilder/BlockActionsContext";
import { blockRegistry } from "../components/PageBuilder/blocks";
import type { BlockConfig } from "@shared/schema-types";

describe("In-Canvas Editing & Toolbar", () => {
  it("renders Edit button when selected and not editing, then triggers onStartEditing", () => {
    const onStartEditing = vi.fn();
    const onStopEditing = vi.fn();
    const onSelect = vi.fn();

    const block: BlockConfig = {
      id: "test-heading-1",
      name: "core/heading",
      type: "block",
      parentId: null,
      content: {
        kind: "text",
        value: "Heading text",
        level: 2,
      },
    };

    render(
      <BlockActionsProvider
        value={{
          selectedBlockId: "test-heading-1",
          editingBlockId: null,
          onSelect,
          onStartEditing,
          onStopEditing,
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={true}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </BlockActionsProvider>,
    );

    const editBtn = screen.getByRole("button", { name: /Edit block/i });
    expect(editBtn).toBeDefined();

    fireEvent.click(editBtn);
    expect(onStartEditing).toHaveBeenCalledWith("test-heading-1");
  });

  it("renders Done button when isEditing is true, and hides the drag handle", () => {
    const onStartEditing = vi.fn();
    const onStopEditing = vi.fn();

    const block: BlockConfig = {
      id: "test-heading-2",
      name: "core/heading",
      type: "block",
      parentId: null,
      content: {
        kind: "text",
        value: "Heading text",
        level: 2,
      },
    };

    render(
      <BlockActionsProvider
        value={{
          selectedBlockId: "test-heading-2",
          editingBlockId: "test-heading-2",
          onSelect: vi.fn(),
          onStartEditing,
          onStopEditing,
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={true}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          dragHandleProps={{ "data-testid": "drag-handle" }}
        />
      </BlockActionsProvider>,
    );

    const doneBtn = screen.getByRole("button", { name: /Done editing/i });
    expect(doneBtn).toBeDefined();

    // Drag handle should be hidden during active editing
    expect(screen.queryByTitle(/Drag to reorder/i)).toBeNull();

    fireEvent.click(doneBtn);
    expect(onStopEditing).toHaveBeenCalled();
  });

  it("starts editing on double-click", () => {
    const onStartEditing = vi.fn();

    const block: BlockConfig = {
      id: "test-heading-3",
      name: "core/heading",
      type: "block",
      parentId: null,
      content: {
        kind: "text",
        value: "Heading text",
        level: 2,
      },
    };

    render(
      <BlockActionsProvider
        value={{
          selectedBlockId: null,
          editingBlockId: null,
          onSelect: vi.fn(),
          onStartEditing,
          onStopEditing: vi.fn(),
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={false}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </BlockActionsProvider>,
    );

    fireEvent.doubleClick(screen.getByText("Heading text"));
    expect(onStartEditing).toHaveBeenCalledWith("test-heading-3");
  });

  it("renders an inline text editor on a heading block while editing", () => {
    const onBlockChange = vi.fn();

    const block: BlockConfig = {
      id: "test-heading-4",
      name: "core/heading",
      type: "block",
      parentId: null,
      content: {
        kind: "text",
        value: "Heading text",
        level: 2,
      },
    };

    render(
      <BlockActionsProvider
        value={{
          selectedBlockId: "test-heading-4",
          editingBlockId: "test-heading-4",
          onSelect: vi.fn(),
          onStartEditing: vi.fn(),
          onStopEditing: vi.fn(),
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={true}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onBlockChange={onBlockChange}
        />
      </BlockActionsProvider>,
    );

    const editor = screen.getByDisplayValue("Heading text");
    expect(editor.tagName).toBe("TEXTAREA");

    fireEvent.change(editor, { target: { value: "New heading" } });
    const updated = onBlockChange.mock.calls[0][0] as BlockConfig;
    expect((updated.content as { value?: string }).value).toBe("New heading");
  });

  it("hides the Edit button and ignores double-click on blocks without inline canvas editing", () => {
    const onStartEditing = vi.fn();

    const block: BlockConfig = {
      id: "test-audio-1",
      name: "core/audio",
      type: "block",
      parentId: null,
      content: {
        kind: "media",
        mediaType: "audio",
        url: "https://example.com/podcast.mp3",
      },
    };

    const { container } = render(
      <BlockActionsProvider
        value={{
          selectedBlockId: "test-audio-1",
          editingBlockId: null,
          onSelect: vi.fn(),
          onStartEditing,
          onStopEditing: vi.fn(),
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={true}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          dragHandleProps={{ "data-testid": "drag-handle" }}
        />
      </BlockActionsProvider>,
    );

    expect(screen.queryByRole("button", { name: /Edit block/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Drag to reorder/i })).toBeDefined();

    const blockEl = container.querySelector('[data-block-id="test-audio-1"]');
    expect(blockEl).not.toBeNull();
    fireEvent.doubleClick(blockEl!);
    expect(onStartEditing).not.toHaveBeenCalled();
  });

  it("never shows editing chrome or Done button for non-editable blocks even if editingBlockId matches", () => {
    const block: BlockConfig = {
      id: "test-video-1",
      name: "core/video",
      type: "block",
      parentId: null,
      content: {
        kind: "media",
        mediaType: "video",
        url: "https://example.com/clip.mp4",
      },
    };

    const { container } = render(
      <BlockActionsProvider
        value={{
          selectedBlockId: "test-video-1",
          editingBlockId: "test-video-1",
          onSelect: vi.fn(),
          onStartEditing: vi.fn(),
          onStopEditing: vi.fn(),
          hoveredBlockId: null,
          onHoverBlock: vi.fn(),
          onDuplicate: vi.fn(),
          onDelete: vi.fn(),
          hoverHighlight: null,
        }}
      >
        <BlockRenderer
          block={block}
          isSelected={true}
          isPreview={false}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      </BlockActionsProvider>,
    );

    expect(screen.queryByRole("button", { name: /Done editing/i })).toBeNull();
    expect(container.querySelector(".npb-canvas-block-editing")).toBeNull();
  });
});

function collectBlockSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) return collectBlockSourceFiles(fullPath);
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) return [];
    return [fullPath];
  });
}

type BlockEditSignals = {
  definesBlock: boolean;
  usesIsEditing: boolean;
  declaresCanEditOnCanvas: boolean;
};

/**
 * Tokenize TS/JSX source with TypeScript's scanner (skipping whitespace and comments)
 * and detect real code tokens for block definitions, `isEditing`, and `canEditOnCanvas: true`.
 */
function inspectBlockEditSignals(source: string): BlockEditSignals {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.JSX,
    source,
  );

  let definesBlock = false;
  let usesIsEditing = false;
  let declaresCanEditOnCanvas = false;

  let prevKind: ts.SyntaxKind = ts.SyntaxKind.Unknown;
  let prevPrevText = "";
  let prevText = "";
  const templateBraceDepths: number[] = [];

  let kind = scanner.scan();
  while (kind !== ts.SyntaxKind.EndOfFileToken) {
    if (kind === ts.SyntaxKind.TemplateHead) {
      templateBraceDepths.push(0);
    } else if (templateBraceDepths.length > 0) {
      if (kind === ts.SyntaxKind.OpenBraceToken) {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      } else if (kind === ts.SyntaxKind.CloseBraceToken) {
        const depth = templateBraceDepths[templateBraceDepths.length - 1];
        if (depth === 0) {
          kind = scanner.reScanTemplateToken(false);
          if (kind === ts.SyntaxKind.TemplateTail) {
            templateBraceDepths.pop();
          }
        } else {
          templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
        }
      }
    }

    const text = scanner.getTokenText();

    if (kind === ts.SyntaxKind.Identifier) {
      if (text === "createBlockDefinition") definesBlock = true;
      if (text === "isEditing") usesIsEditing = true;
    }

    if (
      kind === ts.SyntaxKind.TrueKeyword &&
      prevKind === ts.SyntaxKind.ColonToken &&
      prevPrevText === "canEditOnCanvas"
    ) {
      declaresCanEditOnCanvas = true;
    }

    prevPrevText = prevText;
    prevKind = kind;
    prevText = kind === ts.SyntaxKind.Identifier ? text : "";
    kind = scanner.scan();
  }

  return { definesBlock, usesIsEditing, declaresCanEditOnCanvas };
}

describe("canEditOnCanvas registry guardrail", () => {
  const EXPECTED_EDITABLE_BLOCKS = [
    "core/accordion-item",
    "core/button",
    "core/code",
    "core/heading",
    "core/image",
    "core/list",
    "core/paragraph",
    "core/preformatted",
    "core/pullquote",
    "core/quote",
    "core/step",
    "core/table",
  ].sort();

  it("marks only the expected inline-editable blocks in blockRegistry", () => {
    const markedEditable = Object.entries(blockRegistry)
      .filter(([, def]) => Boolean(def.canEditOnCanvas))
      .map(([name]) => name)
      .sort();

    expect(markedEditable).toEqual(EXPECTED_EDITABLE_BLOCKS);
  });

  it("ignores comments and strings mentioning isEditing or canEditOnCanvas", () => {
    const sample = [
      "// This block does not use isEditing",
      "/* canEditOnCanvas: true */",
      'const note = "isEditing and canEditOnCanvas: true";',
      'const docsUrl = "https://example.com/guide";',
    ].join("\n");

    const signals = inspectBlockEditSignals(sample);
    expect(signals.usesIsEditing).toBe(false);
    expect(signals.declaresCanEditOnCanvas).toBe(false);
  });

  it("keeps canEditOnCanvas in sync with every block file that reads isEditing", () => {
    const blocksDir = resolve(__dirname, "../components/PageBuilder/blocks");
    const blockFiles = collectBlockSourceFiles(blocksDir).filter((filePath) => {
      const name = relative(blocksDir, filePath);
      return name !== "types.ts" && name !== "createBlockDefinition.tsx";
    });

    const mismatches = blockFiles
      .map((filePath) => {
        const signals = inspectBlockEditSignals(readFileSync(filePath, "utf8"));
        if (!signals.definesBlock) return null;
        if (signals.usesIsEditing === signals.declaresCanEditOnCanvas) return null;
        return {
          file: relative(blocksDir, filePath),
          usesIsEditing: signals.usesIsEditing,
          declaresFlag: signals.declaresCanEditOnCanvas,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    expect(mismatches).toEqual([]);
  });
});
