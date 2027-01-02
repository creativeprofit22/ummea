import { expect, test } from "bun:test";
import { scripts } from "../package.json";

// Without it only fresh copies break, which a run in a set-up folder never shows.
test("the suite sets up its shared tools before the parallel files start", () => {
  expect(scripts.pretest).toBe("bun scripts/test-setup.ts");
});
