// The project budget with money set aside for paid jobs still running, so two jobs at once can't
// pass the limit. The journal keeps what was spent; what is set aside lives in memory only.
import type { Budget, Journal } from "./journal";

export const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;
// Sounds cost fractions of a cent, which two decimals would show as $0.00.
export const exactUsd = (microUsd: number) =>
  `$${(microUsd / 1_000_000).toFixed(4).replace(/0{1,2}$/, "")}`;

export class OverBudgetError extends Error {}

export interface PaidBudget {
  /** Counts money set aside as spent; null when no budget was ever set. */
  budget(projectId: string): Budget | null;
  charge(projectId: string, microUsd: number): void;
  /** Sets the price aside, or throws OverBudgetError. Returns its release, safe to call twice. */
  reserve(
    projectId: string,
    what: string,
    microUsd: number,
    money?: (microUsd: number) => string,
  ): () => void;
  /** Sets it aside without a limit check, for a job that is already sent. */
  hold(projectId: string, microUsd: number): () => void;
}

export function createPaidBudget(journal: Pick<Journal, "budget" | "charge">): PaidBudget {
  const held = new Map<string, number>();
  const budget = (projectId: string) => {
    const saved = journal.budget(projectId);
    return saved && { ...saved, spentMicroUsd: saved.spentMicroUsd + (held.get(projectId) ?? 0) };
  };
  const hold = (projectId: string, microUsd: number) => {
    const add = (amount: number) => held.set(projectId, (held.get(projectId) ?? 0) + amount);
    add(microUsd);
    let open = true;
    return () => {
      if (open) add(-microUsd);
      open = false;
    };
  };
  return {
    budget,
    charge: (projectId, microUsd) => void journal.charge(projectId, microUsd),
    hold,
    reserve(projectId, what, microUsd, money = usd) {
      const now = budget(projectId);
      const left = (now?.limitMicroUsd ?? 0) - (now?.spentMicroUsd ?? 0);
      if (microUsd > left)
        throw new OverBudgetError(
          `This ${what} costs about ${money(microUsd)}; ${
            now
              ? `the budget has ${money(Math.max(0, left))} left`
              : "set a budget for this project first"
          }`,
        );
      return hold(projectId, microUsd);
    },
  };
}
