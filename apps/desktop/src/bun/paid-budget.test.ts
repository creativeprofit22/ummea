import { expect, test } from "bun:test";
import type { Budget } from "./journal";
import { OverBudgetError, createPaidBudget, exactUsd } from "./paid-budget";

const start = (limitMicroUsd: number) => {
  const saved: Budget = { limitMicroUsd, spentMicroUsd: 0 };
  const paid = createPaidBudget({
    budget: (id) => (id === "p" ? { ...saved } : null),
    charge: (_, amount) => {
      saved.spentMicroUsd += amount;
      return saved;
    },
  });
  return { paid, spent: () => paid.budget("p")!.spentMicroUsd };
};

test("money set aside by one job is not there for the next, until it is released", () => {
  const { paid, spent } = start(30_000);
  const picture = paid.reserve("p", "image", 25_000);
  expect(() => paid.reserve("p", "sound", 12_500, exactUsd)).toThrow(
    "This sound costs about $0.0125; the budget has $0.005 left",
  );
  paid.charge("p", 10_000);
  picture();
  picture();
  expect(spent()).toBe(10_000);
  paid.reserve("p", "sound", 12_500);
  expect(spent()).toBe(22_500);
});

test("a sent job is held past the limit; a project with no budget can't pay", () => {
  const { paid, spent } = start(1_000);
  paid.hold("p", 5_000);
  expect(spent()).toBe(5_000);
  expect(() => paid.reserve("p", "image", 1)).toThrow("has $0.00 left");
  expect(() => paid.reserve("none", "image", 1)).toThrow(OverBudgetError);
  expect(paid.budget("none")).toBeNull();
});

test("small prices keep their decimals", () => {
  expect([12_500, 60_000, 1_000, 1_250_000, 0].map(exactUsd)).toEqual([
    "$0.0125",
    "$0.06",
    "$0.001",
    "$1.25",
    "$0.00",
  ]);
});
