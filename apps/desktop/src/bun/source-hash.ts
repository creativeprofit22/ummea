// Bun macro (import it `with { type: "macro" }`): hashes source files at build time, so a cache
// name follows the code that makes the cached output instead of a version someone must remember to bump.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function sourceHash(...files: string[]): string {
  const hash = createHash("sha256");
  // Line endings vary by checkout; they never change output.
  for (const file of files)
    hash.update(readFileSync(join(import.meta.dir, file), "utf8").replaceAll("\r\n", "\n"));
  return hash.digest("hex").slice(0, 10);
}
