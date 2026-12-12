import { expect, test } from "bun:test";
import { name } from "./index";

test("core exports its name", () => {
  expect(name).toBe("ummea");
});
