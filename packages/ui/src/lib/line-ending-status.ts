import type { LineEnding, RawLineEndingState } from "@inkshine/editor-core";

export type LineEndingKind = "lf" | "crlf" | "mixed";

export interface LineEndingStatusInput {
  readonly rawLineEnding: RawLineEndingState;
  readonly activeLineEnding: LineEnding;
  readonly systemDefaultLineEnding: LineEnding;
}

export interface LineEndingStatusInfo {
  readonly kind: LineEndingKind;
  readonly isMixed: boolean;
  readonly isNonStandard: boolean;
  readonly isWarning: boolean;
  readonly label: "Mixed" | "CRLF" | "LF";
  readonly targetOnClick: LineEnding;
  readonly tooltip: string;
  readonly ariaLabel: string;
}

function lineEndingName(ending: LineEnding): string {
  return ending === "\r\n" ? "Windows (CRLF)" : "Linux (LF)";
}

export function describeLineEndingStatus({
  rawLineEnding,
  activeLineEnding,
  systemDefaultLineEnding,
}: LineEndingStatusInput): LineEndingStatusInfo {
  const kind: LineEndingKind =
    rawLineEnding === "mixed"
      ? "mixed"
      : rawLineEnding === "\r\n" || (rawLineEnding === "none" && activeLineEnding === "\r\n")
        ? "crlf"
        : "lf";

  const isMixed = kind === "mixed";
  const isNonStandard =
    kind === "mixed" ||
    (kind === "crlf" && systemDefaultLineEnding === "\n") ||
    (kind === "lf" && systemDefaultLineEnding === "\r\n");
  const isWarning = isMixed || isNonStandard;
  const label: LineEndingStatusInfo["label"] =
    kind === "mixed" ? "Mixed" : kind === "crlf" ? "CRLF" : "LF";
  const targetOnClick: LineEnding = isWarning
    ? systemDefaultLineEnding
    : activeLineEnding === "\r\n"
      ? "\n"
      : "\r\n";

  const targetName = lineEndingName(targetOnClick);

  let tooltip: string;
  let ariaLabel: string;

  if (kind === "mixed") {
    tooltip = `Mixed line endings (LF & CRLF) — non-standard for this system. Click to normalize to ${targetName}`;
    ariaLabel = `Warning: Mixed line endings (LF and CRLF), non-standard for this system. Click to normalize to ${targetName}`;
  } else if (kind === "crlf" && isNonStandard) {
    tooltip =
      "Non-standard line endings: all Windows (CRLF) on a Linux/Unix (LF) system — click to normalize to Linux (LF)";
    ariaLabel =
      "Warning: Non-standard line endings, all Windows (CRLF) on a Linux/Unix (LF) system. Click to normalize to Linux (LF)";
  } else if (kind === "lf" && isNonStandard) {
    tooltip =
      "Non-standard line endings: all Linux (LF) on a Windows (CRLF) system — click to normalize to Windows (CRLF)";
    ariaLabel =
      "Warning: Non-standard line endings, all Linux (LF) on a Windows (CRLF) system. Click to normalize to Windows (CRLF)";
  } else if (kind === "crlf") {
    tooltip = `Line endings: Windows (CRLF) — click to normalize to ${targetName}`;
    ariaLabel = `Line endings: Windows (CRLF). Click to normalize to ${targetName}`;
  } else {
    tooltip = `Line endings: Linux (LF) — click to normalize to ${targetName}`;
    ariaLabel = `Line endings: Linux (LF). Click to normalize to ${targetName}`;
  }

  return {
    kind,
    isMixed,
    isNonStandard,
    isWarning,
    label,
    targetOnClick,
    tooltip,
    ariaLabel,
  };
}
