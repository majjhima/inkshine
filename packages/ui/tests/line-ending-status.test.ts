import { describe, expect, it } from "vitest";
import { describeLineEndingStatus } from "../src/lib/line-ending-status.ts";

describe("describeLineEndingStatus", () => {
  describe("on Linux/Unix (LF) system", () => {
    const systemDefaultLineEnding = "\n" as const;

    it("describes standard pure LF without warning", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "\n",
          activeLineEnding: "\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "lf",
        isMixed: false,
        isNonStandard: false,
        isWarning: false,
        label: "LF",
        targetOnClick: "\r\n",
        tooltip: "Line endings: Linux (LF) — click to normalize to Windows (CRLF)",
        ariaLabel: "Line endings: Linux (LF). Click to normalize to Windows (CRLF)",
      });
    });

    it("warns on all-CRLF files and normalizes to LF on click", () => {
      for (const activeLineEnding of ["\r\n", "\n"] as const) {
        expect(
          describeLineEndingStatus({
            rawLineEnding: "\r\n",
            activeLineEnding,
            systemDefaultLineEnding,
          }),
        ).toEqual({
          kind: "crlf",
          isMixed: false,
          isNonStandard: true,
          isWarning: true,
          label: "CRLF",
          targetOnClick: "\n",
          tooltip:
            "Non-standard line endings: all Windows (CRLF) on a Linux/Unix (LF) system — click to normalize to Linux (LF)",
          ariaLabel:
            "Warning: Non-standard line endings, all Windows (CRLF) on a Linux/Unix (LF) system. Click to normalize to Linux (LF)",
        });
      }
    });

    it("warns on mixed line endings and normalizes to LF on click", () => {
      for (const activeLineEnding of ["\n", "\r\n"] as const) {
        expect(
          describeLineEndingStatus({
            rawLineEnding: "mixed",
            activeLineEnding,
            systemDefaultLineEnding,
          }),
        ).toEqual({
          kind: "mixed",
          isMixed: true,
          isNonStandard: true,
          isWarning: true,
          label: "Mixed",
          targetOnClick: "\n",
          tooltip:
            "Mixed line endings (LF & CRLF) — non-standard for this system. Click to normalize to Linux (LF)",
          ariaLabel:
            "Warning: Mixed line endings (LF and CRLF), non-standard for this system. Click to normalize to Linux (LF)",
        });
      }
    });

    it("treats empty/single-line files with active LF as standard", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "none",
          activeLineEnding: "\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "lf",
        isMixed: false,
        isNonStandard: false,
        isWarning: false,
        label: "LF",
        targetOnClick: "\r\n",
        tooltip: "Line endings: Linux (LF) — click to normalize to Windows (CRLF)",
        ariaLabel: "Line endings: Linux (LF). Click to normalize to Windows (CRLF)",
      });
    });

    it("warns on empty/single-line files with non-standard active CRLF", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "none",
          activeLineEnding: "\r\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "crlf",
        isMixed: false,
        isNonStandard: true,
        isWarning: true,
        label: "CRLF",
        targetOnClick: "\n",
        tooltip:
          "Non-standard line endings: all Windows (CRLF) on a Linux/Unix (LF) system — click to normalize to Linux (LF)",
        ariaLabel:
          "Warning: Non-standard line endings, all Windows (CRLF) on a Linux/Unix (LF) system. Click to normalize to Linux (LF)",
      });
    });
  });

  describe("on Windows (CRLF) system", () => {
    const systemDefaultLineEnding = "\r\n" as const;

    it("describes standard pure CRLF without warning", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "\r\n",
          activeLineEnding: "\r\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "crlf",
        isMixed: false,
        isNonStandard: false,
        isWarning: false,
        label: "CRLF",
        targetOnClick: "\n",
        tooltip: "Line endings: Windows (CRLF) — click to normalize to Linux (LF)",
        ariaLabel: "Line endings: Windows (CRLF). Click to normalize to Linux (LF)",
      });
    });

    it("warns on all-LF files and normalizes to CRLF on click", () => {
      for (const activeLineEnding of ["\n", "\r\n"] as const) {
        expect(
          describeLineEndingStatus({
            rawLineEnding: "\n",
            activeLineEnding,
            systemDefaultLineEnding,
          }),
        ).toEqual({
          kind: "lf",
          isMixed: false,
          isNonStandard: true,
          isWarning: true,
          label: "LF",
          targetOnClick: "\r\n",
          tooltip:
            "Non-standard line endings: all Linux (LF) on a Windows (CRLF) system — click to normalize to Windows (CRLF)",
          ariaLabel:
            "Warning: Non-standard line endings, all Linux (LF) on a Windows (CRLF) system. Click to normalize to Windows (CRLF)",
        });
      }
    });

    it("warns on mixed line endings and normalizes to CRLF on click", () => {
      for (const activeLineEnding of ["\n", "\r\n"] as const) {
        expect(
          describeLineEndingStatus({
            rawLineEnding: "mixed",
            activeLineEnding,
            systemDefaultLineEnding,
          }),
        ).toEqual({
          kind: "mixed",
          isMixed: true,
          isNonStandard: true,
          isWarning: true,
          label: "Mixed",
          targetOnClick: "\r\n",
          tooltip:
            "Mixed line endings (LF & CRLF) — non-standard for this system. Click to normalize to Windows (CRLF)",
          ariaLabel:
            "Warning: Mixed line endings (LF and CRLF), non-standard for this system. Click to normalize to Windows (CRLF)",
        });
      }
    });

    it("treats empty/single-line files with active CRLF as standard", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "none",
          activeLineEnding: "\r\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "crlf",
        isMixed: false,
        isNonStandard: false,
        isWarning: false,
        label: "CRLF",
        targetOnClick: "\n",
        tooltip: "Line endings: Windows (CRLF) — click to normalize to Linux (LF)",
        ariaLabel: "Line endings: Windows (CRLF). Click to normalize to Linux (LF)",
      });
    });

    it("warns on empty/single-line files with non-standard active LF", () => {
      expect(
        describeLineEndingStatus({
          rawLineEnding: "none",
          activeLineEnding: "\n",
          systemDefaultLineEnding,
        }),
      ).toEqual({
        kind: "lf",
        isMixed: false,
        isNonStandard: true,
        isWarning: true,
        label: "LF",
        targetOnClick: "\r\n",
        tooltip:
          "Non-standard line endings: all Linux (LF) on a Windows (CRLF) system — click to normalize to Windows (CRLF)",
        ariaLabel:
          "Warning: Non-standard line endings, all Linux (LF) on a Windows (CRLF) system. Click to normalize to Windows (CRLF)",
      });
    });
  });
});
