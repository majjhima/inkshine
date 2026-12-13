import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export const inkshineHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "var(--ink-magenta)" },
  { tag: [t.string, t.special(t.string)], color: "var(--ink-green)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--ink-orange)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--ink-blue)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--ink-yellow)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--ink-cyan)" },
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: "var(--ink-muted-fg)",
    fontStyle: "italic",
  },
  { tag: [t.operator, t.punctuation], color: "var(--ink-muted-fg)" },
  { tag: [t.invalid], color: "var(--ink-red)", textDecoration: "underline wavy" },
  { tag: [t.heading], color: "var(--ink-fg)", fontWeight: "700" },
  { tag: [t.link, t.url], color: "var(--ink-accent)" },
]);

export const inkshineBaseTheme: Extension = [
  syntaxHighlighting(inkshineHighlightStyle, { fallback: true }),
  EditorView.theme({
    "&": {
      height: "100%",
      backgroundColor: "var(--ink-bg)",
      color: "var(--ink-fg)",
      fontSize: "var(--ink-font-size, 15px)",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "var(--ink-font-mono, 'JetBrains Mono', ui-monospace, monospace)",
      lineHeight: "1.65",
      padding: "16px 24px 48px",
    },
    ".cm-content": {
      maxWidth: "960px",
      caretColor: "var(--ink-accent)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--ink-accent)",
    },
    ".cm-selectionLayer": {
      zIndex: "2",
      pointerEvents: "none",
    },
    "&.cm-focused .cm-selectionBackground": {
      backgroundColor: "color-mix(in srgb, var(--ink-accent) 34%, transparent)",
    },
    ".cm-selectionBackground": {
      backgroundColor: "color-mix(in srgb, var(--ink-muted-fg) 22%, transparent)",
    },
    ".cm-activeLine": {
      backgroundColor: "color-mix(in srgb, var(--ink-surface-elevated) 45%, transparent)",
    },
    ".cm-gutters": {
      backgroundColor: "var(--ink-bg)",
      color: "var(--ink-muted-fg)",
      borderRight: "1px solid var(--ink-border)",
      paddingRight: "8px",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "transparent",
      color: "var(--ink-fg)",
    },
    ".cm-panels": {
      backgroundColor: "var(--ink-surface)",
      color: "var(--ink-fg)",
      borderColor: "var(--ink-border)",
    },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--ink-yellow) 28%, transparent)",
      outline: "1px solid color-mix(in srgb, var(--ink-yellow) 60%, transparent)",
    },
    ".cm-tooltip": {
      backgroundColor: "var(--ink-surface-elevated)",
      color: "var(--ink-fg)",
      border: "1px solid var(--ink-border)",
    },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
      backgroundColor: "var(--ink-selection)",
      color: "var(--ink-fg)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "color-mix(in srgb, var(--ink-accent) 40%, transparent)",
    },
  }),
];
