import { describe, expectTypeOf, it } from "vitest";

import type { getDb } from "./client";
import type { Db, Tx } from "./types";

describe("Db", () => {
  it("accepts the app database and an open transaction", () => {
    expectTypeOf<ReturnType<typeof getDb>>().toExtend<Db>();
    expectTypeOf<Tx>().toExtend<Db>();
  });
});
