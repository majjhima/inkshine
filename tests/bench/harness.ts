// Browser side of tests/bench-editor.mjs. Builds the editor the same way packages/ui/App.svelte does:
// createManagedEditorState -> new EditorView -> reconfigureMode for mode toggles.
import { EditorView } from "@codemirror/view";
import "@inkshine/editor-core/styles.css";
import {
  type ManagedEditorState,
  blockWidgetsField,
  createManagedEditorState,
  reconfigureMode,
  rescanEffect,
} from "@inkshine/editor-core";

type Mode = "wysiwyg" | "raw" | "reading";

let view: EditorView | null = null;
let managed: ManagedEditorState | null = null;
let docChanges = 0;
let dirty = false;

// performance.now(), not the rAF argument: every callback in a frame gets the same frame timestamp.
const frame = () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now())));

function current(): EditorView {
  if (!view) throw new Error("No editor mounted");
  return view;
}

const bench = {
  async mount(doc: string, filePath: string, assetDir: string) {
    const parent = document.getElementById("editor-root");
    if (!parent) throw new Error("Missing #editor-root");
    view?.destroy();
    docChanges = 0;
    const t0 = performance.now();
    managed = await createManagedEditorState({
      filePath,
      doc,
      mode: "wysiwyg",
      vimEnabled: false,
      themeMode: "dark",
      resolveAsset: (rel) => `/@fs${assetDir}/${encodeURI(rel)}`,
      // Same dirty check App.svelte does on every keystroke.
      onDocChange: (next) => {
        docChanges += 1;
        dirty = !next.eq(saved);
      },
    });
    const saved = managed.state.doc;
    view = new EditorView({ state: managed.state, parent });
    const mountMs = performance.now() - t0;
    await frame();
    await frame();
    return { mountMs, firstPaintMs: performance.now() - t0 };
  },

  async setMode(mode: Mode) {
    if (!managed) throw new Error("No editor mounted");
    reconfigureMode(current(), managed, mode);
    await frame();
    await frame();
  },

  // sliceDoc, not doc.toString(): only the state knows a CRLF file's line break
  getText: () => current().state.sliceDoc(),
  docChanges: () => docChanges,
  lineCount: () => current().state.doc.lines,

  // Work for one cursor move = synchronous dispatch + CM6's deferred measure pass (runs in rAF).
  // `before` is queued ahead of CM's measure callback and `after` behind it, so after - before
  // brackets the measure/layout work without counting idle time waiting for the frame.
  async moveTo(lineNo: number) {
    const v = current();
    const pos = v.state.doc.line(Math.max(1, Math.min(lineNo, v.state.doc.lines))).from;
    const before = frame();
    const t0 = performance.now();
    v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    const dispatchMs = performance.now() - t0;
    const after = frame();
    const measureMs = (await after) - (await before);
    return { dispatchMs, totalMs: dispatchMs + measureMs };
  },

  // Types n chars mid-doc, then deletes them; returns per-keystroke ms and the final dirty flag.
  async typeChars(n: number) {
    const v = current();
    let pos = v.state.doc.line(Math.floor(v.state.doc.lines / 2)).from;
    const times: number[] = [];
    const dispatchTimes: number[] = [];
    const key = async (change: { from: number; to?: number; insert?: string }) => {
      const before = frame();
      const t0 = performance.now();
      v.dispatch({ changes: change, userEvent: "input.type" });
      const dispatchMs = performance.now() - t0;
      dispatchTimes.push(dispatchMs);
      times.push(dispatchMs + ((await frame()) - (await before)));
    };
    for (let i = 0; i < n; i += 1) await key({ from: pos++, insert: "x" });
    const dirtyAfterTyping = dirty;
    for (let i = 0; i < n; i += 1) await key({ from: --pos, to: pos + 1 });
    return { times, dispatchTimes, dirtyAfterTyping, dirtyAfterDelete: dirty };
  },

  // Cost of the full block rescan that runs once typing pauses, and proof the timer fires.
  async deferredRescan() {
    const v = current();
    const t0 = performance.now();
    v.dispatch({ effects: rescanEffect.of(null) });
    const rescanMs = performance.now() - t0;
    v.dispatch({ changes: { from: v.state.doc.length, insert: "x" } });
    const staleAfterEdit = v.state.field(blockWidgetsField).stale;
    // Background parsing can re-mark it stale a few times on a big doc; it must settle.
    let staleAfterPause = true;
    for (let waited = 0; waited < 2000 && staleAfterPause; waited += 50) {
      await new Promise((r) => setTimeout(r, 50));
      staleAfterPause = v.state.field(blockWidgetsField).stale;
    }
    v.dispatch({ changes: { from: v.state.doc.length - 1, to: v.state.doc.length } });
    return { rescanMs, staleAfterEdit, staleAfterPause };
  },

  previewCounts: () => ({
    inline: document.querySelectorAll(".ink-strong, .ink-em, .ink-inline-code, .ink-link").length,
    tableCells: document.querySelectorAll(".ink-table-cell").length,
    scrollable: current().scrollDOM.scrollHeight > current().scrollDOM.clientHeight,
  }),
};

(window as unknown as { __bench: typeof bench }).__bench = bench;
