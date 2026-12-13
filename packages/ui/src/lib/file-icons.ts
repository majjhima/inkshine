export type FileIconId =
  | "folder"
  | "folder-open"
  | "markdown"
  | "readme"
  | "text"
  | "pdf"
  | "latex"
  | "diff"
  | "typescript"
  | "javascript"
  | "react"
  | "svelte"
  | "vue"
  | "html"
  | "css"
  | "wasm"
  | "python"
  | "rust"
  | "go"
  | "c-cpp"
  | "csharp"
  | "java"
  | "kotlin"
  | "swift"
  | "php"
  | "ruby"
  | "dart"
  | "lua"
  | "haskell"
  | "clojure"
  | "julia"
  | "r-lang"
  | "shell"
  | "sql"
  | "proto"
  | "cmake"
  | "json"
  | "yaml"
  | "toml"
  | "config"
  | "env"
  | "package"
  | "lock"
  | "git"
  | "docker"
  | "image"
  | "svg"
  | "test"
  | "file";

export type SvgPrimitive =
  | {
      readonly tag: "path";
      readonly d: string;
      readonly fill?: string;
      readonly stroke?: string;
      readonly sw?: string;
      readonly opacity?: string;
    }
  | {
      readonly tag: "rect";
      readonly x: string;
      readonly y: string;
      readonly w: string;
      readonly h: string;
      readonly rx?: string;
      readonly fill?: string;
      readonly stroke?: string;
      readonly sw?: string;
      readonly opacity?: string;
    }
  | {
      readonly tag: "circle";
      readonly cx: string;
      readonly cy: string;
      readonly r: string;
      readonly fill?: string;
      readonly stroke?: string;
      readonly sw?: string;
      readonly opacity?: string;
    }
  | {
      readonly tag: "line";
      readonly x1: string;
      readonly y1: string;
      readonly x2: string;
      readonly y2: string;
      readonly stroke?: string;
      readonly sw?: string;
      readonly opacity?: string;
    };

export interface FileIconSpec {
  readonly id: FileIconId;
  readonly label: string;
  readonly sample: string;
  readonly darkColor: string;
  readonly lightColor: string;
  readonly shapes: readonly SvgPrimitive[];
}

export const FILE_ICONS: Readonly<Record<FileIconId, FileIconSpec>> = {
  folder: {
    id: "folder",
    label: "Folder",
    sample: "packages/",
    darkColor: "#5eead4",
    lightColor: "#0f766e",
    shapes: [
      {
        tag: "path",
        d: "M1.75 4.25C1.75 3.42 2.42 2.75 3.25 2.75H6.15L7.6 4.4H12.75C13.58 4.4 14.25 5.07 14.25 5.9V11.75C14.25 12.58 13.58 13.25 12.75 13.25H3.25C2.42 13.25 1.75 12.58 1.75 11.75V4.25Z",
        fill: "currentColor",
        opacity: "0.24",
      },
      {
        tag: "path",
        d: "M1.75 4.25C1.75 3.42 2.42 2.75 3.25 2.75H6.15L7.6 4.4H12.75C13.58 4.4 14.25 5.07 14.25 5.9V11.75C14.25 12.58 13.58 13.25 12.75 13.25H3.25C2.42 13.25 1.75 12.58 1.75 11.75V4.25Z",
        stroke: "currentColor",
        sw: "1.35",
      },
    ],
  },
  "folder-open": {
    id: "folder-open",
    label: "Folder Open",
    sample: "src/",
    darkColor: "#5eead4",
    lightColor: "#0f766e",
    shapes: [
      {
        tag: "path",
        d: "M1.75 11.8V4.2C1.75 3.4 2.4 2.75 3.2 2.75H6.05L7.45 4.35H12.2C13 4.35 13.65 5 13.65 5.8V6.75",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "path",
        d: "M2.15 12.75L3.65 7.4C3.8 6.85 4.3 6.5 4.88 6.5H13.65C14.32 6.5 14.78 7.14 14.58 7.78L13.25 12.15C13.08 12.72 12.56 13.1 11.96 13.1H3.25C2.5 13.1 1.96 13.45 2.15 12.75Z",
        fill: "currentColor",
        opacity: "0.28",
      },
      {
        tag: "path",
        d: "M2.15 12.55L3.65 7.4C3.8 6.85 4.3 6.5 4.88 6.5H13.55C14.2 6.5 14.66 7.12 14.48 7.75L13.22 12.1C13.06 12.68 12.53 13.1 11.92 13.1H3.15C2.42 13.1 1.96 13.2 2.15 12.55Z",
        stroke: "currentColor",
        sw: "1.35",
      },
    ],
  },
  markdown: {
    id: "markdown",
    label: "Markdown",
    sample: "notes.md",
    darkColor: "#38bdf8",
    lightColor: "#0284c7",
    shapes: [
      {
        tag: "path",
        d: "M1.6 11.8V4.2L4.7 8.3L7.8 4.2V11.8",
        stroke: "currentColor",
        sw: "1.7",
      },
      {
        tag: "path",
        d: "M12.3 4.2V11.3M10 9.1L12.3 11.6L14.6 9.1",
        stroke: "currentColor",
        sw: "1.65",
      },
    ],
  },
  readme: {
    id: "readme",
    label: "README / Guide",
    sample: "README.md",
    darkColor: "#2dd4bf",
    lightColor: "#0d9488",
    shapes: [
      {
        tag: "path",
        d: "M8 4.1C6.8 3.2 4.9 2.9 2.25 3.15V12.1C4.9 11.85 6.8 12.15 8 13.1C9.2 12.15 11.1 11.85 13.75 12.1V3.15C11.1 2.9 9.2 3.2 8 4.1Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M8 4.1C6.8 3.2 4.9 2.9 2.25 3.15V12.1C4.9 11.85 6.8 12.15 8 13.1C9.2 12.15 11.1 11.85 13.75 12.1V3.15C11.1 2.9 9.2 3.2 8 4.1Z",
        stroke: "currentColor",
        sw: "1.35",
      },
      { tag: "line", x1: "8", y1: "4.1", x2: "8", y2: "13.1", stroke: "currentColor", sw: "1.25" },
    ],
  },
  text: {
    id: "text",
    label: "Plain Text",
    sample: "LICENSE",
    darkColor: "#cbd5e1",
    lightColor: "#475569",
    shapes: [
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        fill: "currentColor",
        opacity: "0.12",
      },
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M9.25 2.25V5.75H12.75", stroke: "currentColor", sw: "1.25" },
      {
        tag: "line",
        x1: "5.25",
        y1: "8.25",
        x2: "10.75",
        y2: "8.25",
        stroke: "currentColor",
        sw: "1.25",
      },
      {
        tag: "line",
        x1: "5.25",
        y1: "10.75",
        x2: "9.25",
        y2: "10.75",
        stroke: "currentColor",
        sw: "1.25",
      },
    ],
  },
  pdf: {
    id: "pdf",
    label: "PDF",
    sample: "spec.pdf",
    darkColor: "#fb7185",
    lightColor: "#e11d48",
    shapes: [
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        fill: "currentColor",
        opacity: "0.2",
      },
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M9.25 2.25V5.75H12.75", stroke: "currentColor", sw: "1.25" },
      {
        tag: "path",
        d: "M5.3 11.4V7.5H7.2C8.1 7.5 8.6 8 8.6 8.75C8.6 9.5 8.1 10 7.2 10H5.3",
        stroke: "currentColor",
        sw: "1.35",
      },
    ],
  },
  latex: {
    id: "latex",
    label: "LaTeX / TeX",
    sample: "paper.tex",
    darkColor: "#34d399",
    lightColor: "#059669",
    shapes: [
      {
        tag: "path",
        d: "M12.4 3.5H3.6L8.6 8L3.6 12.5H12.4",
        stroke: "currentColor",
        sw: "1.6",
      },
      {
        tag: "line",
        x1: "12.4",
        y1: "3.5",
        x2: "12.4",
        y2: "4.9",
        stroke: "currentColor",
        sw: "1.5",
      },
      {
        tag: "line",
        x1: "12.4",
        y1: "11.1",
        x2: "12.4",
        y2: "12.5",
        stroke: "currentColor",
        sw: "1.5",
      },
    ],
  },
  diff: {
    id: "diff",
    label: "Diff / Patch",
    sample: "fix.patch",
    darkColor: "#4ade80",
    lightColor: "#16a34a",
    shapes: [
      { tag: "line", x1: "8", y1: "2.8", x2: "8", y2: "8.2", stroke: "currentColor", sw: "1.7" },
      {
        tag: "line",
        x1: "5.3",
        y1: "5.5",
        x2: "10.7",
        y2: "5.5",
        stroke: "currentColor",
        sw: "1.7",
      },
      { tag: "line", x1: "4.6", y1: "11.8", x2: "11.4", y2: "11.8", stroke: "#fb7185", sw: "1.8" },
    ],
  },
  typescript: {
    id: "typescript",
    label: "TypeScript",
    sample: "index.ts",
    darkColor: "#3b82f6",
    lightColor: "#2563eb",
    shapes: [
      { tag: "path", d: "M1.8 4.3H7.5M4.65 4.3V12.2", stroke: "currentColor", sw: "1.75" },
      {
        tag: "path",
        d: "M13.6 5.4C13 4.4 11.7 4 10.5 4.3C9.4 4.6 8.9 5.5 9.2 6.4C9.5 7.3 10.6 7.6 11.7 8C13.1 8.4 14 9.1 13.7 10.5C13.4 11.8 12.1 12.4 10.7 12.2C9.7 12.1 9 11.6 8.6 10.9",
        stroke: "currentColor",
        sw: "1.65",
      },
    ],
  },
  javascript: {
    id: "javascript",
    label: "JavaScript",
    sample: "build.mjs",
    darkColor: "#facc15",
    lightColor: "#ca8a04",
    shapes: [
      {
        tag: "path",
        d: "M6.3 4.2V9.8C6.3 11.3 5.4 12.2 4 12.2C3 12.2 2.4 11.7 2 11.1",
        stroke: "currentColor",
        sw: "1.75",
      },
      {
        tag: "path",
        d: "M13.6 5.4C13 4.4 11.7 4 10.5 4.3C9.4 4.6 8.9 5.5 9.2 6.4C9.5 7.3 10.6 7.6 11.7 8C13.1 8.4 14 9.1 13.7 10.5C13.4 11.8 12.1 12.4 10.7 12.2C9.7 12.1 9 11.6 8.6 10.9",
        stroke: "currentColor",
        sw: "1.65",
      },
    ],
  },
  react: {
    id: "react",
    label: "React / JSX",
    sample: "App.tsx",
    darkColor: "#22d3ee",
    lightColor: "#0891b2",
    shapes: [
      { tag: "circle", cx: "8", cy: "8", r: "1.6", fill: "currentColor" },
      {
        tag: "path",
        d: "M8 5.1C11.7 5.1 14.3 6.4 14.3 8C14.3 9.6 11.7 10.9 8 10.9C4.3 10.9 1.7 9.6 1.7 8C1.7 6.4 4.3 5.1 8 5.1Z",
        stroke: "currentColor",
        sw: "1.15",
      },
      {
        tag: "path",
        d: "M5.5 6.6C7.3 3.4 9.8 1.7 11.1 2.5C12.5 3.3 12.2 6.3 10.4 9.4C8.6 12.6 6.2 14.3 4.8 13.5C3.5 12.7 3.8 9.7 5.5 6.6Z",
        stroke: "currentColor",
        sw: "1.15",
      },
      {
        tag: "path",
        d: "M10.5 6.6C8.7 3.4 6.2 1.7 4.9 2.5C3.5 3.3 3.8 6.3 5.6 9.4C7.4 12.6 9.8 14.3 11.2 13.5C12.5 12.7 12.2 9.7 10.5 6.6Z",
        stroke: "currentColor",
        sw: "1.15",
      },
    ],
  },
  svelte: {
    id: "svelte",
    label: "Svelte",
    sample: "App.svelte",
    darkColor: "#ff6b35",
    lightColor: "#ea580c",
    shapes: [
      {
        tag: "path",
        d: "M11.6 3.6C10.5 2.1 8.4 1.8 6.8 2.8L4.5 4.3C3.1 5.2 2.7 7 3.5 8.4C3.8 8.9 4.2 9.3 4.7 9.5C4.1 10.4 4.1 11.6 4.8 12.5C5.9 14 8 14.3 9.6 13.3L11.9 11.8C13.3 10.9 13.7 9.1 12.9 7.7C12.6 7.2 12.2 6.8 11.7 6.6C12.3 5.7 12.3 4.5 11.6 3.6Z",
        fill: "currentColor",
        opacity: "0.24",
      },
      {
        tag: "path",
        d: "M11.6 3.6C10.5 2.1 8.4 1.8 6.8 2.8L4.5 4.3C3.1 5.2 2.7 7 3.5 8.4C3.8 8.9 4.2 9.3 4.7 9.5C4.1 10.4 4.1 11.6 4.8 12.5C5.9 14 8 14.3 9.6 13.3L11.9 11.8C13.3 10.9 13.7 9.1 12.9 7.7C12.6 7.2 12.2 6.8 11.7 6.6C12.3 5.7 12.3 4.5 11.6 3.6Z",
        stroke: "currentColor",
        sw: "1.35",
      },
      { tag: "path", d: "M6.5 6.3L9.6 4.4M6.4 11.6L9.5 9.7", stroke: "currentColor", sw: "1.3" },
    ],
  },
  vue: {
    id: "vue",
    label: "Vue",
    sample: "Card.vue",
    darkColor: "#34d399",
    lightColor: "#059669",
    shapes: [
      {
        tag: "path",
        d: "M1.9 3.1H5.1L8 8.1L10.9 3.1H14.1L8 13.5L1.9 3.1Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M1.9 3.1L8 13.5L14.1 3.1",
        stroke: "currentColor",
        sw: "1.45",
      },
      {
        tag: "path",
        d: "M5 3.1L8 8.2L11 3.1",
        stroke: "#6ee7b7",
        sw: "1.35",
      },
    ],
  },
  html: {
    id: "html",
    label: "HTML / XML",
    sample: "index.html",
    darkColor: "#fb923c",
    lightColor: "#ea580c",
    shapes: [
      { tag: "path", d: "M5.2 4.3L1.8 8L5.2 11.7", stroke: "currentColor", sw: "1.55" },
      { tag: "path", d: "M10.8 4.3L14.2 8L10.8 11.7", stroke: "currentColor", sw: "1.55" },
      {
        tag: "line",
        x1: "9.3",
        y1: "3.3",
        x2: "6.7",
        y2: "12.7",
        stroke: "currentColor",
        sw: "1.4",
      },
    ],
  },
  css: {
    id: "css",
    label: "CSS / Styles",
    sample: "styles.css",
    darkColor: "#60a5fa",
    lightColor: "#2563eb",
    shapes: [
      {
        tag: "line",
        x1: "6.2",
        y1: "2.6",
        x2: "4.8",
        y2: "13.4",
        stroke: "currentColor",
        sw: "1.55",
      },
      {
        tag: "line",
        x1: "11.2",
        y1: "2.6",
        x2: "9.8",
        y2: "13.4",
        stroke: "currentColor",
        sw: "1.55",
      },
      { tag: "line", x1: "2.6", y1: "6", x2: "13.4", y2: "6", stroke: "currentColor", sw: "1.55" },
      {
        tag: "line",
        x1: "2.1",
        y1: "10.1",
        x2: "12.9",
        y2: "10.1",
        stroke: "currentColor",
        sw: "1.55",
      },
    ],
  },
  wasm: {
    id: "wasm",
    label: "WebAssembly",
    sample: "mod.wat",
    darkColor: "#818cf8",
    lightColor: "#4f46e5",
    shapes: [
      {
        tag: "path",
        d: "M2.3 2.5H6.1A1.9 1.9 0 0 0 9.9 2.5H13.7V13.5H2.3V2.5Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M2.3 2.5H6.1A1.9 1.9 0 0 0 9.9 2.5H13.7V13.5H2.3V2.5Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M4.5 7.4L5.8 11.1L7.3 8.2L8.8 11.1L10.1 7.4",
        stroke: "currentColor",
        sw: "1.3",
      },
    ],
  },
  python: {
    id: "python",
    label: "Python",
    sample: "main.py",
    darkColor: "#38bdf8",
    lightColor: "#2563eb",
    shapes: [
      {
        tag: "path",
        d: "M7.9 2.1C5.4 2.1 5.6 3.3 5.6 3.3V4.8H8.2V5.4H4.1C4.1 5.4 2.4 5.2 2.4 7.8C2.4 10.4 3.9 10.3 3.9 10.3H4.9V8.9C4.9 8.9 4.8 7.5 6.3 7.5H9.2C9.2 7.5 10.4 7.5 10.4 6.2V3.5C10.4 3.5 10.6 2.1 7.9 2.1Z",
        fill: "currentColor",
        opacity: "0.28",
      },
      {
        tag: "path",
        d: "M7.9 2.1C5.4 2.1 5.6 3.3 5.6 3.3V4.8H8.2V5.4H4.1C4.1 5.4 2.4 5.2 2.4 7.8C2.4 10.4 3.9 10.3 3.9 10.3H4.9V8.9C4.9 8.9 4.8 7.5 6.3 7.5H9.2C9.2 7.5 10.4 7.5 10.4 6.2V3.5C10.4 3.5 10.6 2.1 7.9 2.1Z",
        stroke: "currentColor",
        sw: "1.2",
      },
      {
        tag: "path",
        d: "M8.1 13.9C10.6 13.9 10.4 12.7 10.4 12.7V11.2H7.8V10.6H11.9C11.9 10.6 13.6 10.8 13.6 8.2C13.6 5.6 12.1 5.7 12.1 5.7H11.1V7.1C11.1 7.1 11.2 8.5 9.7 8.5H6.8C6.8 8.5 5.6 8.5 5.6 9.8V12.5C5.6 12.5 5.4 13.9 8.1 13.9Z",
        fill: "#facc15",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M8.1 13.9C10.6 13.9 10.4 12.7 10.4 12.7V11.2H7.8V10.6H11.9C11.9 10.6 13.6 10.8 13.6 8.2C13.6 5.6 12.1 5.7 12.1 5.7H11.1V7.1C11.1 7.1 11.2 8.5 9.7 8.5H6.8C6.8 8.5 5.6 8.5 5.6 9.8V12.5C5.6 12.5 5.4 13.9 8.1 13.9Z",
        stroke: "#eab308",
        sw: "1.2",
      },
      { tag: "circle", cx: "6.8", cy: "3.7", r: "0.7", fill: "currentColor" },
      { tag: "circle", cx: "9.2", cy: "12.3", r: "0.7", fill: "#eab308" },
    ],
  },
  rust: {
    id: "rust",
    label: "Rust",
    sample: "lib.rs",
    darkColor: "#fb923c",
    lightColor: "#c2410c",
    shapes: [
      { tag: "circle", cx: "8", cy: "8", r: "4.6", fill: "currentColor", opacity: "0.22" },
      { tag: "circle", cx: "8", cy: "8", r: "4.6", stroke: "currentColor", sw: "1.35" },
      { tag: "circle", cx: "8", cy: "8", r: "1.7", stroke: "currentColor", sw: "1.25" },
      {
        tag: "path",
        d: "M8 1.6V3.2M8 12.8V14.4M1.6 8H3.2M12.8 8H14.4M3.5 3.5L4.65 4.65M11.35 11.35L12.5 12.5M12.5 3.5L11.35 4.65M4.65 11.35L3.5 12.5",
        stroke: "currentColor",
        sw: "1.45",
      },
    ],
  },
  go: {
    id: "go",
    label: "Go",
    sample: "server.go",
    darkColor: "#22d3ee",
    lightColor: "#0891b2",
    shapes: [
      {
        tag: "line",
        x1: "1.6",
        y1: "5.9",
        x2: "4.1",
        y2: "5.9",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "line",
        x1: "1.2",
        y1: "8.1",
        x2: "3.5",
        y2: "8.1",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "line",
        x1: "2.1",
        y1: "10.3",
        x2: "4.2",
        y2: "10.3",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "path",
        d: "M9.3 6.2C8.7 5.3 7.4 5 6.4 5.7C5.4 6.4 5.2 8.2 5.8 9.6C6.4 10.9 8.1 11.1 9.1 10.3C9.6 9.9 9.8 9.2 9.8 8.4H7.9",
        stroke: "currentColor",
        sw: "1.45",
      },
      { tag: "circle", cx: "12.5", cy: "8.1", r: "2.1", stroke: "currentColor", sw: "1.4" },
    ],
  },
  "c-cpp": {
    id: "c-cpp",
    label: "C / C++ / Systems",
    sample: "core.cpp",
    darkColor: "#60a5fa",
    lightColor: "#2563eb",
    shapes: [
      {
        tag: "path",
        d: "M8 1.8L13.5 5V11L8 14.2L2.5 11V5L8 1.8Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M8 1.8L13.5 5V11L8 14.2L2.5 11V5L8 1.8Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M9.9 6.3C9.3 5.6 8.3 5.4 7.4 5.8C6.3 6.3 5.8 7.6 6.2 8.9C6.6 10.2 8.1 10.8 9.4 10.2C9.6 10.1 9.8 9.9 10 9.7",
        stroke: "currentColor",
        sw: "1.45",
      },
    ],
  },
  csharp: {
    id: "csharp",
    label: "C#",
    sample: "Program.cs",
    darkColor: "#c084fc",
    lightColor: "#7e22ce",
    shapes: [
      {
        tag: "path",
        d: "M7.6 5.1C6.8 4.2 5.2 4 4 4.8C2.6 5.7 2.2 7.8 2.8 9.6C3.4 11.4 5.4 12.1 7 11.3C7.3 11.1 7.6 10.9 7.8 10.6",
        stroke: "currentColor",
        sw: "1.6",
      },
      {
        tag: "line",
        x1: "10.6",
        y1: "5.2",
        x2: "9.8",
        y2: "10.8",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "line",
        x1: "13.1",
        y1: "5.2",
        x2: "12.3",
        y2: "10.8",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "line", x1: "8.9", y1: "7", x2: "14.2", y2: "7", stroke: "currentColor", sw: "1.3" },
      {
        tag: "line",
        x1: "8.6",
        y1: "9.1",
        x2: "13.9",
        y2: "9.1",
        stroke: "currentColor",
        sw: "1.3",
      },
    ],
  },
  java: {
    id: "java",
    label: "Java / Groovy",
    sample: "Main.java",
    darkColor: "#fb923c",
    lightColor: "#ea580c",
    shapes: [
      {
        tag: "path",
        d: "M3 6.5H10.6V9.8C10.6 11.5 9.2 12.8 7.5 12.8H6.1C4.4 12.8 3 11.5 3 9.8V6.5Z",
        fill: "currentColor",
        opacity: "0.24",
      },
      {
        tag: "path",
        d: "M3 6.5H10.6V9.8C10.6 11.5 9.2 12.8 7.5 12.8H6.1C4.4 12.8 3 11.5 3 9.8V6.5Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M10.6 7.3H12.1C13 7.3 13.6 7.9 13.6 8.8C13.6 9.7 13 10.3 12.1 10.3H10.6",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M5.4 4.5C5.1 3.7 5.8 3.2 5.6 2.3M8.2 4.5C7.9 3.7 8.6 3.2 8.4 2.3",
        stroke: "currentColor",
        sw: "1.2",
      },
    ],
  },
  kotlin: {
    id: "kotlin",
    label: "Kotlin",
    sample: "App.kt",
    darkColor: "#a855f7",
    lightColor: "#7e22ce",
    shapes: [
      {
        tag: "path",
        d: "M2.6 2.6H13.4L8 8L13.4 13.4H2.6V2.6Z",
        fill: "currentColor",
        opacity: "0.26",
      },
      {
        tag: "path",
        d: "M2.6 2.6H13.4L8 8L13.4 13.4H2.6V2.6Z",
        stroke: "currentColor",
        sw: "1.35",
      },
      { tag: "line", x1: "2.6", y1: "8.2", x2: "8.2", y2: "2.6", stroke: "#f472b6", sw: "1.25" },
    ],
  },
  swift: {
    id: "swift",
    label: "Swift",
    sample: "App.swift",
    darkColor: "#ff6b35",
    lightColor: "#ea580c",
    shapes: [
      {
        tag: "path",
        d: "M9.4 2.4C12.1 4.4 13.4 7.5 12.4 10.4C13.1 11.2 13.5 12 13.6 12.8C12.3 12.3 11.4 12.2 10.4 12.5C8.1 13.6 4.7 13.1 2.2 10.5C4.5 11.4 6.8 11.1 8.4 10.1C6.1 8.7 4.4 6.6 3.3 4.3C5.2 5.7 7.1 6.7 8.8 7.3C7.2 5.7 6 4.1 5.4 2.9C7.3 4.4 8.9 5.5 10.1 6.1C10.4 4.8 10.1 3.5 9.4 2.4Z",
        fill: "currentColor",
        opacity: "0.28",
      },
      {
        tag: "path",
        d: "M9.4 2.4C12.1 4.4 13.4 7.5 12.4 10.4C13.1 11.2 13.5 12 13.6 12.8C12.3 12.3 11.4 12.2 10.4 12.5C8.1 13.6 4.7 13.1 2.2 10.5C4.5 11.4 6.8 11.1 8.4 10.1C6.1 8.7 4.4 6.6 3.3 4.3C5.2 5.7 7.1 6.7 8.8 7.3C7.2 5.7 6 4.1 5.4 2.9C7.3 4.4 8.9 5.5 10.1 6.1C10.4 4.8 10.1 3.5 9.4 2.4Z",
        stroke: "currentColor",
        sw: "1.2",
      },
    ],
  },
  php: {
    id: "php",
    label: "PHP",
    sample: "index.php",
    darkColor: "#a78bfa",
    lightColor: "#6d28d9",
    shapes: [
      {
        tag: "path",
        d: "M8 3.6C12 3.6 14.5 5.5 14.5 8C14.5 10.5 12 12.4 8 12.4C4 12.4 1.5 10.5 1.5 8C1.5 5.5 4 3.6 8 3.6Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M8 3.6C12 3.6 14.5 5.5 14.5 8C14.5 10.5 12 12.4 8 12.4C4 12.4 1.5 10.5 1.5 8C1.5 5.5 4 3.6 8 3.6Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M4.5 10.2L5.3 6.2H6.7C7.3 6.2 7.6 6.6 7.5 7.2C7.4 7.8 7 8.2 6.3 8.2H4.9",
        stroke: "currentColor",
        sw: "1.2",
      },
      {
        tag: "path",
        d: "M9.1 10.2L9.9 6.2H11.3C11.9 6.2 12.2 6.6 12.1 7.2C12 7.8 11.6 8.2 10.9 8.2H9.5",
        stroke: "currentColor",
        sw: "1.2",
      },
    ],
  },
  ruby: {
    id: "ruby",
    label: "Ruby / Crystal",
    sample: "app.rb",
    darkColor: "#fb3765",
    lightColor: "#e11d48",
    shapes: [
      {
        tag: "path",
        d: "M4.4 2.8H11.6L14 6.2L8 13.4L2 6.2L4.4 2.8Z",
        fill: "currentColor",
        opacity: "0.25",
      },
      {
        tag: "path",
        d: "M4.4 2.8H11.6L14 6.2L8 13.4L2 6.2L4.4 2.8Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M2 6.2H14M5.6 6.2L8 13.4L10.4 6.2L8 2.8L5.6 6.2Z",
        stroke: "currentColor",
        sw: "1.1",
      },
    ],
  },
  dart: {
    id: "dart",
    label: "Dart",
    sample: "main.dart",
    darkColor: "#22d3ee",
    lightColor: "#0284c7",
    shapes: [
      {
        tag: "path",
        d: "M3.2 4.6L6.4 2.2L12.8 5.2L13.6 11.4L10.8 13.6L4.6 12.8L3.2 4.6Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M3.2 4.6L6.4 2.2L12.8 5.2L13.6 11.4L10.8 13.6L4.6 12.8L3.2 4.6Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M3.2 4.6L12.8 12.2", stroke: "currentColor", sw: "1.25" },
    ],
  },
  lua: {
    id: "lua",
    label: "Lua",
    sample: "init.lua",
    darkColor: "#60a5fa",
    lightColor: "#1d4ed8",
    shapes: [
      { tag: "circle", cx: "7.5", cy: "8.5", r: "4.8", fill: "currentColor", opacity: "0.26" },
      { tag: "circle", cx: "7.5", cy: "8.5", r: "4.8", stroke: "currentColor", sw: "1.35" },
      { tag: "circle", cx: "9.2", cy: "6.8", r: "1.3", fill: "currentColor" },
      { tag: "circle", cx: "13", cy: "3.1", r: "1.35", fill: "currentColor" },
    ],
  },
  haskell: {
    id: "haskell",
    label: "Haskell / FP",
    sample: "Main.hs",
    darkColor: "#c084fc",
    lightColor: "#7c3aed",
    shapes: [
      { tag: "path", d: "M2.2 3.5L5.4 8L2.2 12.5", stroke: "currentColor", sw: "1.5" },
      { tag: "path", d: "M5.8 3.5L11.6 12.5M8.7 8L5.8 12.5", stroke: "currentColor", sw: "1.5" },
      { tag: "line", x1: "10.6", y1: "6.7", x2: "14", y2: "6.7", stroke: "#f472b6", sw: "1.4" },
      { tag: "line", x1: "11.6", y1: "9.3", x2: "14", y2: "9.3", stroke: "#f472b6", sw: "1.4" },
    ],
  },
  clojure: {
    id: "clojure",
    label: "Clojure / Lisp",
    sample: "core.clj",
    darkColor: "#4ade80",
    lightColor: "#15803d",
    shapes: [
      { tag: "path", d: "M4.5 2.7C2.5 4.9 2.5 11.1 4.5 13.3", stroke: "currentColor", sw: "1.5" },
      {
        tag: "path",
        d: "M11.5 2.7C13.5 4.9 13.5 11.1 11.5 13.3",
        stroke: "currentColor",
        sw: "1.5",
      },
      { tag: "path", d: "M6.2 4.6L9.9 11.4M8 8L6.1 11.4", stroke: "#60a5fa", sw: "1.45" },
    ],
  },
  julia: {
    id: "julia",
    label: "Julia",
    sample: "model.jl",
    darkColor: "#c084fc",
    lightColor: "#7c3aed",
    shapes: [
      { tag: "circle", cx: "8", cy: "4.6", r: "2.3", fill: "#4ade80", opacity: "0.35" },
      { tag: "circle", cx: "8", cy: "4.6", r: "2.3", stroke: "#4ade80", sw: "1.3" },
      { tag: "circle", cx: "4.7", cy: "10.6", r: "2.3", fill: "#fb7185", opacity: "0.35" },
      { tag: "circle", cx: "4.7", cy: "10.6", r: "2.3", stroke: "#fb7185", sw: "1.3" },
      { tag: "circle", cx: "11.3", cy: "10.6", r: "2.3", fill: "currentColor", opacity: "0.35" },
      { tag: "circle", cx: "11.3", cy: "10.6", r: "2.3", stroke: "currentColor", sw: "1.3" },
    ],
  },
  "r-lang": {
    id: "r-lang",
    label: "R",
    sample: "stats.R",
    darkColor: "#38bdf8",
    lightColor: "#0284c7",
    shapes: [
      {
        tag: "path",
        d: "M7.5 3.6C11.2 3.6 13.8 5.2 13.8 7.4C13.8 9.6 11.2 11.2 7.5 11.2C3.8 11.2 1.6 9.6 1.6 7.4C1.6 5.2 3.8 3.6 7.5 3.6Z",
        stroke: "#94a3b8",
        sw: "1.2",
        opacity: "0.7",
      },
      {
        tag: "path",
        d: "M6.4 13V5.4H9.4C10.8 5.4 11.6 6.1 11.6 7.3C11.6 8.4 10.8 9.2 9.4 9.2H6.4M9.1 9.2L11.8 13",
        stroke: "currentColor",
        sw: "1.6",
      },
    ],
  },
  shell: {
    id: "shell",
    label: "Shell / Script",
    sample: "deploy.sh",
    darkColor: "#4ade80",
    lightColor: "#16a34a",
    shapes: [
      {
        tag: "rect",
        x: "1.75",
        y: "2.75",
        w: "12.5",
        h: "10.5",
        rx: "2",
        fill: "currentColor",
        opacity: "0.2",
      },
      {
        tag: "rect",
        x: "1.75",
        y: "2.75",
        w: "12.5",
        h: "10.5",
        rx: "2",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M4.5 6L7 8L4.5 10", stroke: "currentColor", sw: "1.45" },
      {
        tag: "line",
        x1: "8.2",
        y1: "10",
        x2: "11.5",
        y2: "10",
        stroke: "currentColor",
        sw: "1.45",
      },
    ],
  },
  sql: {
    id: "sql",
    label: "SQL / Database",
    sample: "schema.sql",
    darkColor: "#22d3ee",
    lightColor: "#0891b2",
    shapes: [
      {
        tag: "path",
        d: "M3 4.3C3 3.2 5.2 2.4 8 2.4C10.8 2.4 13 3.2 13 4.3V11.7C13 12.8 10.8 13.6 8 13.6C5.2 13.6 3 12.8 3 11.7V4.3Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M13 4.3C13 5.4 10.8 6.2 8 6.2C5.2 6.2 3 5.4 3 4.3C3 3.2 5.2 2.4 8 2.4C10.8 2.4 13 3.2 13 4.3ZM3 4.3V11.7C3 12.8 5.2 13.6 8 13.6C10.8 13.6 13 12.8 13 11.7V4.3M3 8C3 9.1 5.2 9.9 8 9.9C10.8 9.9 13 9.1 13 8",
        stroke: "currentColor",
        sw: "1.25",
      },
    ],
  },
  proto: {
    id: "proto",
    label: "Protobuf / GraphQL",
    sample: "api.proto",
    darkColor: "#f472b6",
    lightColor: "#db2777",
    shapes: [
      {
        tag: "path",
        d: "M8 2.6L12.7 5.3V10.7L8 13.4L3.3 10.7V5.3L8 2.6Z",
        stroke: "currentColor",
        sw: "1.25",
      },
      {
        tag: "path",
        d: "M8 2.6L12.7 10.7H3.3L8 2.6Z",
        stroke: "currentColor",
        sw: "1.1",
        opacity: "0.7",
      },
      { tag: "circle", cx: "8", cy: "2.6", r: "1.1", fill: "currentColor" },
      { tag: "circle", cx: "12.7", cy: "10.7", r: "1.1", fill: "currentColor" },
      { tag: "circle", cx: "3.3", cy: "10.7", r: "1.1", fill: "currentColor" },
    ],
  },
  cmake: {
    id: "cmake",
    label: "CMake / Build",
    sample: "CMakeLists.txt",
    darkColor: "#fb7185",
    lightColor: "#e11d48",
    shapes: [
      { tag: "path", d: "M8 2.1L13.7 13.2H2.3L8 2.1Z", fill: "currentColor", opacity: "0.2" },
      { tag: "path", d: "M8 2.1L13.7 13.2H2.3L8 2.1Z", stroke: "currentColor", sw: "1.3" },
      {
        tag: "path",
        d: "M8 2.1L8.9 9.7M2.3 13.2L8.9 9.7M5.5 11.5L13.7 13.2",
        stroke: "#38bdf8",
        sw: "1.15",
      },
    ],
  },
  json: {
    id: "json",
    label: "JSON",
    sample: "settings.json",
    darkColor: "#fbbf24",
    lightColor: "#d97706",
    shapes: [
      {
        tag: "path",
        d: "M6.1 2.75C4.9 2.75 4.4 3.35 4.4 4.45V6.2C4.4 7.05 3.85 7.6 3 8C3.85 8.4 4.4 8.95 4.4 9.8V11.55C4.4 12.65 4.9 13.25 6.1 13.25",
        stroke: "currentColor",
        sw: "1.55",
      },
      {
        tag: "path",
        d: "M9.9 2.75C11.1 2.75 11.6 3.35 11.6 4.45V6.2C11.6 7.05 12.15 7.6 13 8C12.15 8.4 11.6 8.95 11.6 9.8V11.55C11.6 12.65 11.1 13.25 9.9 13.25",
        stroke: "currentColor",
        sw: "1.55",
      },
      { tag: "circle", cx: "8", cy: "8", r: "1.1", fill: "currentColor" },
    ],
  },
  yaml: {
    id: "yaml",
    label: "YAML",
    sample: "ci.yml",
    darkColor: "#f472b6",
    lightColor: "#db2777",
    shapes: [
      { tag: "circle", cx: "3.2", cy: "4.2", r: "1.2", fill: "currentColor" },
      {
        tag: "line",
        x1: "5.8",
        y1: "4.2",
        x2: "13.2",
        y2: "4.2",
        stroke: "currentColor",
        sw: "1.45",
      },
      { tag: "circle", cx: "5.4", cy: "8", r: "1.2", fill: "currentColor" },
      { tag: "line", x1: "8", y1: "8", x2: "13.2", y2: "8", stroke: "currentColor", sw: "1.45" },
      { tag: "circle", cx: "5.4", cy: "11.8", r: "1.2", fill: "currentColor" },
      {
        tag: "line",
        x1: "8",
        y1: "11.8",
        x2: "11.8",
        y2: "11.8",
        stroke: "currentColor",
        sw: "1.45",
      },
    ],
  },
  toml: {
    id: "toml",
    label: "TOML / INI",
    sample: "colors.toml",
    darkColor: "#fb923c",
    lightColor: "#ea580c",
    shapes: [
      { tag: "path", d: "M4.8 3H2.6V13H4.8", stroke: "currentColor", sw: "1.5" },
      { tag: "path", d: "M11.2 3H13.4V13H11.2", stroke: "currentColor", sw: "1.5" },
      { tag: "path", d: "M5.8 5.5H10.2M8 5.5V11", stroke: "currentColor", sw: "1.5" },
    ],
  },
  config: {
    id: "config",
    label: "Config",
    sample: "tsconfig.json",
    darkColor: "#94a3b8",
    lightColor: "#475569",
    shapes: [
      {
        tag: "line",
        x1: "2.4",
        y1: "4.4",
        x2: "13.6",
        y2: "4.4",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "circle",
        cx: "5.6",
        cy: "4.4",
        r: "1.55",
        fill: "var(--ink-surface, #1e2128)",
        stroke: "currentColor",
        sw: "1.35",
      },
      { tag: "line", x1: "2.4", y1: "8", x2: "13.6", y2: "8", stroke: "currentColor", sw: "1.35" },
      {
        tag: "circle",
        cx: "10.4",
        cy: "8",
        r: "1.55",
        fill: "var(--ink-surface, #1e2128)",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "line",
        x1: "2.4",
        y1: "11.6",
        x2: "13.6",
        y2: "11.6",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "circle",
        cx: "6.8",
        cy: "11.6",
        r: "1.55",
        fill: "var(--ink-surface, #1e2128)",
        stroke: "currentColor",
        sw: "1.35",
      },
    ],
  },
  env: {
    id: "env",
    label: "Env / Secrets",
    sample: ".env.local",
    darkColor: "#facc15",
    lightColor: "#ca8a04",
    shapes: [
      { tag: "circle", cx: "5.5", cy: "8", r: "3", fill: "currentColor", opacity: "0.24" },
      { tag: "circle", cx: "5.5", cy: "8", r: "3", stroke: "currentColor", sw: "1.4" },
      { tag: "path", d: "M8.5 8H13.7M11.6 8V10.1M13.7 8V9.7", stroke: "currentColor", sw: "1.45" },
    ],
  },
  package: {
    id: "package",
    label: "Package",
    sample: "package.json",
    darkColor: "#4ade80",
    lightColor: "#16a34a",
    shapes: [
      {
        tag: "path",
        d: "M8 1.9L13.5 5V11L8 14.1L2.5 11V5L8 1.9Z",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "path",
        d: "M8 1.9L13.5 5V11L8 14.1L2.5 11V5L8 1.9Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M2.5 5L8 8.1L13.5 5M8 8.1V14.1", stroke: "currentColor", sw: "1.25" },
    ],
  },
  lock: {
    id: "lock",
    label: "Lockfile",
    sample: "pnpm-lock.yaml",
    darkColor: "#94a3b8",
    lightColor: "#64748b",
    shapes: [
      {
        tag: "rect",
        x: "3.2",
        y: "7.1",
        w: "9.6",
        h: "6.4",
        rx: "1.6",
        fill: "currentColor",
        opacity: "0.2",
      },
      {
        tag: "rect",
        x: "3.2",
        y: "7.1",
        w: "9.6",
        h: "6.4",
        rx: "1.6",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M5.4 7.1V5.2C5.4 3.7 6.55 2.6 8 2.6C9.45 2.6 10.6 3.7 10.6 5.2V7.1",
        stroke: "currentColor",
        sw: "1.35",
      },
      { tag: "circle", cx: "8", cy: "10.3", r: "1", fill: "currentColor" },
    ],
  },
  git: {
    id: "git",
    label: "Git",
    sample: ".gitignore",
    darkColor: "#f97316",
    lightColor: "#ea580c",
    shapes: [
      { tag: "circle", cx: "4.6", cy: "3.6", r: "1.65", fill: "currentColor", opacity: "0.25" },
      { tag: "circle", cx: "4.6", cy: "3.6", r: "1.65", stroke: "currentColor", sw: "1.35" },
      { tag: "circle", cx: "4.6", cy: "12.4", r: "1.65", fill: "currentColor", opacity: "0.25" },
      { tag: "circle", cx: "4.6", cy: "12.4", r: "1.65", stroke: "currentColor", sw: "1.35" },
      { tag: "circle", cx: "11.4", cy: "6.2", r: "1.65", fill: "currentColor", opacity: "0.25" },
      { tag: "circle", cx: "11.4", cy: "6.2", r: "1.65", stroke: "currentColor", sw: "1.35" },
      {
        tag: "path",
        d: "M4.6 5.3V10.7M11.4 7.9C11.4 10.1 9.6 10.7 6.3 10.7",
        stroke: "currentColor",
        sw: "1.4",
      },
    ],
  },
  docker: {
    id: "docker",
    label: "Docker",
    sample: "Dockerfile",
    darkColor: "#38bdf8",
    lightColor: "#0284c7",
    shapes: [
      {
        tag: "rect",
        x: "2.3",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "rect",
        x: "2.3",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        stroke: "currentColor",
        sw: "1.2",
      },
      {
        tag: "rect",
        x: "6.4",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "rect",
        x: "6.4",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        stroke: "currentColor",
        sw: "1.2",
      },
      {
        tag: "rect",
        x: "10.5",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "rect",
        x: "10.5",
        y: "7.4",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        stroke: "currentColor",
        sw: "1.2",
      },
      {
        tag: "rect",
        x: "6.4",
        y: "3.7",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        fill: "currentColor",
        opacity: "0.22",
      },
      {
        tag: "rect",
        x: "6.4",
        y: "3.7",
        w: "3.1",
        h: "2.7",
        rx: "0.5",
        stroke: "currentColor",
        sw: "1.2",
      },
      { tag: "path", d: "M2.2 12.1H13.8", stroke: "currentColor", sw: "1.4" },
    ],
  },
  image: {
    id: "image",
    label: "Image",
    sample: "banner.png",
    darkColor: "#e879f9",
    lightColor: "#c026d3",
    shapes: [
      {
        tag: "rect",
        x: "2",
        y: "2.75",
        w: "12",
        h: "10.5",
        rx: "1.9",
        fill: "currentColor",
        opacity: "0.2",
      },
      {
        tag: "rect",
        x: "2",
        y: "2.75",
        w: "12",
        h: "10.5",
        rx: "1.9",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "circle", cx: "5.4", cy: "6.1", r: "1.15", fill: "currentColor" },
      {
        tag: "path",
        d: "M2.8 11.7L6.3 8.3L8.8 10.6L10.9 8.7L13.3 11.4",
        stroke: "currentColor",
        sw: "1.3",
      },
    ],
  },
  svg: {
    id: "svg",
    label: "SVG Vector",
    sample: "logo.svg",
    darkColor: "#fbbf24",
    lightColor: "#d97706",
    shapes: [
      { tag: "path", d: "M3 12.2C4.2 6.8 6.8 4.2 12.2 3", stroke: "currentColor", sw: "1.4" },
      {
        tag: "line",
        x1: "4.6",
        y1: "4.6",
        x2: "11.4",
        y2: "11.4",
        stroke: "currentColor",
        sw: "1.15",
        opacity: "0.6",
      },
      { tag: "rect", x: "1.9", y: "11.1", w: "2.4", h: "2.4", rx: "0.5", fill: "currentColor" },
      { tag: "rect", x: "11.1", y: "1.9", w: "2.4", h: "2.4", rx: "0.5", fill: "currentColor" },
      {
        tag: "circle",
        cx: "4.6",
        cy: "4.6",
        r: "1.2",
        stroke: "currentColor",
        sw: "1.2",
        fill: "var(--ink-surface, #1e2128)",
      },
      {
        tag: "circle",
        cx: "11.4",
        cy: "11.4",
        r: "1.2",
        stroke: "currentColor",
        sw: "1.2",
        fill: "var(--ink-surface, #1e2128)",
      },
    ],
  },
  test: {
    id: "test",
    label: "Test Suite",
    sample: "app.test.ts",
    darkColor: "#34d399",
    lightColor: "#059669",
    shapes: [
      {
        tag: "line",
        x1: "5.5",
        y1: "2.3",
        x2: "10.5",
        y2: "2.3",
        stroke: "currentColor",
        sw: "1.35",
      },
      {
        tag: "path",
        d: "M6.4 2.5V5.7L3.1 11.7C2.65 12.5 3.22 13.5 4.15 13.5H11.85C12.78 13.5 13.35 12.5 12.9 11.7L9.6 5.7V2.5",
        stroke: "currentColor",
        sw: "1.3",
      },
      {
        tag: "path",
        d: "M4.55 9.8H11.45L12.7 12C12.95 12.45 12.62 13 12.1 13H3.9C3.38 13 3.05 12.45 3.3 12L4.55 9.8Z",
        fill: "currentColor",
        opacity: "0.38",
      },
    ],
  },
  file: {
    id: "file",
    label: "Generic File",
    sample: "artifact.bin",
    darkColor: "#94a3b8",
    lightColor: "#64748b",
    shapes: [
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        fill: "currentColor",
        opacity: "0.1",
      },
      {
        tag: "path",
        d: "M3.25 2.25H9.5L12.75 5.5V13.75H3.25V2.25Z",
        stroke: "currentColor",
        sw: "1.3",
      },
      { tag: "path", d: "M9.25 2.25V5.75H12.75", stroke: "currentColor", sw: "1.25" },
    ],
  },
};

export const ALL_FILE_ICONS: readonly FileIconSpec[] = Object.values(FILE_ICONS);

const EXACT_NAME_MAP: Readonly<Record<string, FileIconId>> = {
  "package.json": "package",
  "cargo.toml": "package",
  "pyproject.toml": "package",
  "go.mod": "package",
  "go.sum": "lock",
  "pnpm-workspace.yaml": "package",
  "pnpm-lock.yaml": "lock",
  "package-lock.json": "lock",
  "yarn.lock": "lock",
  "cargo.lock": "lock",
  "bun.lock": "lock",
  "bun.lockb": "lock",
  "poetry.lock": "lock",
  "uv.lock": "lock",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".gitkeep": "git",
  dockerfile: "docker",
  containerfile: "docker",
  ".dockerignore": "docker",
  "cmakelists.txt": "cmake",
  build: "cmake",
  makefile: "shell",
  justfile: "shell",
  procfile: "shell",
  gemfile: "ruby",
  rakefile: "ruby",
  "biome.json": "config",
  "biome.jsonc": "config",
  ".editorconfig": "config",
  ".npmrc": "config",
  ".nvmrc": "config",
  ".prettierrc": "config",
  ".eslintrc": "config",
};

const EXT_MAP: Readonly<Record<string, FileIconId>> = {
  // Markdown & Docs
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  mkd: "markdown",
  textile: "markdown",
  txt: "text",
  log: "text",
  csv: "text",
  pdf: "pdf",
  tex: "latex",
  ltx: "latex",
  sty: "latex",
  bib: "latex",
  diff: "diff",
  patch: "diff",
  // Web & Frontend
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react",
  jsx: "react",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  coffee: "javascript",
  svelte: "svelte",
  vue: "vue",
  html: "html",
  htm: "html",
  xml: "html",
  xsl: "html",
  xsd: "html",
  dtd: "html",
  hbs: "html",
  handlebars: "html",
  pug: "html",
  jade: "html",
  jinja: "html",
  jinja2: "html",
  j2: "html",
  liquid: "html",
  vtl: "html",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  pcss: "css",
  styl: "css",
  gss: "css",
  wat: "wasm",
  wast: "wasm",
  wasm: "wasm",
  // Systems & Backend Languages
  py: "python",
  pyi: "python",
  pyw: "python",
  pyx: "python",
  pxd: "python",
  pxi: "python",
  ipynb: "python",
  rs: "rust",
  go: "go",
  c: "c-cpp",
  h: "c-cpp",
  ino: "c-cpp",
  cpp: "c-cpp",
  "c++": "c-cpp",
  cc: "c-cpp",
  cxx: "c-cpp",
  hpp: "c-cpp",
  "h++": "c-cpp",
  hh: "c-cpp",
  hxx: "c-cpp",
  m: "c-cpp",
  mm: "c-cpp",
  d: "c-cpp",
  zig: "c-cpp",
  s: "c-cpp",
  v: "c-cpp",
  sv: "c-cpp",
  svh: "c-cpp",
  vhd: "c-cpp",
  vhdl: "c-cpp",
  f: "c-cpp",
  for: "c-cpp",
  f77: "c-cpp",
  f90: "c-cpp",
  f95: "c-cpp",
  cs: "csharp",
  csx: "csharp",
  csproj: "csharp",
  java: "java",
  groovy: "java",
  gradle: "java",
  scala: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  php: "php",
  php3: "php",
  php4: "php",
  php5: "php",
  php7: "php",
  phtml: "php",
  rb: "ruby",
  erb: "ruby",
  cr: "ruby",
  dart: "dart",
  lua: "lua",
  hs: "haskell",
  lhs: "haskell",
  elm: "haskell",
  ml: "haskell",
  mli: "haskell",
  mll: "haskell",
  mly: "haskell",
  fs: "haskell",
  sml: "haskell",
  erl: "haskell",
  ex: "haskell",
  exs: "haskell",
  clj: "clojure",
  cljs: "clojure",
  cljc: "clojure",
  cljx: "clojure",
  edn: "clojure",
  cl: "clojure",
  lisp: "clojure",
  el: "clojure",
  scm: "clojure",
  ss: "clojure",
  jl: "julia",
  r: "r-lang",
  rmd: "r-lang",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  fish: "shell",
  ps1: "shell",
  psd1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  pl: "shell",
  pm: "shell",
  tcl: "shell",
  // Data, Schema & Build
  sql: "sql",
  cql: "sql",
  pls: "sql",
  sqlite: "sql",
  db: "sql",
  prisma: "sql",
  cypher: "sql",
  cyp: "sql",
  sparql: "sql",
  rq: "sql",
  proto: "proto",
  graphql: "proto",
  gql: "proto",
  avsc: "proto",
  cmake: "cmake",
  bzl: "cmake",
  json: "json",
  jsonc: "json",
  json5: "json",
  jsonld: "json",
  map: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "toml",
  in: "toml",
  conf: "toml",
  cfg: "toml",
  properties: "toml",
  lock: "lock",
  asc: "lock",
  pgp: "lock",
  sig: "lock",
  // Media & Tests
  svg: "svg",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  feature: "test",
};

/**
 * Resolves the appropriate built-in file or folder icon spec for a sidebar entry.
 */
export function resolveFileIcon(
  name: string,
  kind: "file" | "directory",
  expanded = false,
): FileIconSpec {
  if (kind === "directory") {
    return FILE_ICONS[expanded ? "folder-open" : "folder"];
  }
  const lower = name.trim().toLowerCase();
  const exact = EXACT_NAME_MAP[lower];
  if (exact) return FILE_ICONS[exact];

  if (lower === ".env" || lower.startsWith(".env.")) return FILE_ICONS.env;
  if (lower.startsWith("dockerfile.") || lower.startsWith("docker-compose")) {
    return FILE_ICONS.docker;
  }
  if (
    lower.startsWith("readme") ||
    lower.startsWith("changelog") ||
    lower.startsWith("contributing") ||
    lower === "agents.md" ||
    lower === "claude.md"
  ) {
    return FILE_ICONS.readme;
  }
  if (lower.startsWith("license") || lower.startsWith("notice") || lower.startsWith("authors")) {
    return FILE_ICONS.text;
  }
  if (
    /^tsconfig(\..+)?\.json$/i.test(lower) ||
    /^(vite|vitest|svelte|tailwind|eslint|postcss|playwright)\.config\./i.test(lower)
  ) {
    return FILE_ICONS.config;
  }
  if (/(^|[._-])(test|spec)\.[^.]+$/i.test(lower) || /^e2e-[^.]+\.[^.]+$/i.test(lower)) {
    return FILE_ICONS.test;
  }

  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < lower.length - 1) {
    const ext = lower.slice(dotIdx + 1);
    const byExt = EXT_MAP[ext];
    if (byExt) return FILE_ICONS[byExt];
  }
  return FILE_ICONS.file;
}
