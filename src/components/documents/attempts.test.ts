import { describe, expect, it } from "vitest";

import { t } from "@/i18n/es";

import { attemptKind, attemptKindText, isTechnicalAttempt, unavailableReasonText } from "./attempts";

describe("ARCA attempts on the detail screen", () => {
  it("classifies sends, re-checks and our processing failures", () => {
    expect(attemptKind({ outcome: "authorized", unavailableReason: null, detail: null })).toEqual({ kind: "send" });
    expect(attemptKind({ outcome: "unavailable", unavailableReason: "timeout", detail: "socket hang up" })).toEqual({ kind: "send" });
    expect(
      attemptKind({ outcome: "unavailable", unavailableReason: null, detail: "recheck of attempt 12: number covered" }),
    ).toEqual({ kind: "recheck", attemptId: 12 });
    expect(
      attemptKind({ outcome: "not_sent", unavailableReason: null, detail: "processing_failed: Error: boom" }),
    ).toEqual({ kind: "processing_failure" });
    // An ARCA reason means it is a real "could not send", not our failure.
    expect(
      attemptKind({ outcome: "not_sent", unavailableReason: "network", detail: "processing_failed?" }),
    ).toEqual({ kind: "send" });
    expect(isTechnicalAttempt({ outcome: "unavailable", unavailableReason: null, detail: "recheck of attempt 3: x" })).toBe(true);
  });

  it("says it in Spanish, never with the raw English detail", () => {
    const text = attemptKindText({ kind: "recheck", attemptId: 12 })!;
    expect(text).toContain("#12");
    expect(text).not.toMatch(/recheck/i);
    expect(attemptKindText({ kind: "processing_failure" })).toBe(t("documents.attempts.kinds.processingFailure"));
    expect(attemptKindText({ kind: "send" })).toBeNull();
    expect(unavailableReasonText("timeout")).toBe(t("arca.unavailableReasons.timeout"));
    expect(unavailableReasonText("something_new")).toBe(t("documents.attempts.unknownReason"));
  });
});
