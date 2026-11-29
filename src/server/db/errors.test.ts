import { describe, expect, it } from "vitest";

import { isUniqueViolation } from "./errors";

function driverError(code: string, constraint?: string): Error {
  return Object.assign(new Error("driver"), { code, constraint });
}

describe("isUniqueViolation", () => {
  it("matches only a unique violation of the given constraint, wrapped or not", () => {
    const own = driverError("23505", "articles_code_lower_unique");
    expect(isUniqueViolation(own, "articles_code_lower_unique")).toBe(true);
    expect(isUniqueViolation(new Error("query", { cause: own }), "articles_code_lower_unique")).toBe(true);
  });

  it("is false for another constraint, another error or a non-error", () => {
    expect(isUniqueViolation(driverError("23505", "users_email_unique"), "articles_code_lower_unique")).toBe(
      false,
    );
    expect(isUniqueViolation(driverError("23503", "articles_code_lower_unique"), "articles_code_lower_unique")).toBe(
      false,
    );
    expect(isUniqueViolation(new Error("boom"), "articles_code_lower_unique")).toBe(false);
    expect(isUniqueViolation({ code: "23505" }, "articles_code_lower_unique")).toBe(false);
  });
});
