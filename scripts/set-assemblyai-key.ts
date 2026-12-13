// Saves the AssemblyAI key to the OS keychain until a settings screen exists.
// Usage: bun scripts/set-assemblyai-key.ts < key.txt   (or type it and press Ctrl+Z/Ctrl+D)
// Reads stdin, never argv, so the key stays out of shell history.
import { ASSEMBLYAI_KEY, createSecrets } from "../apps/desktop/src/bun/secrets";

if (import.meta.main) {
  const key = (await Bun.stdin.text()).trim();
  if (!key) {
    console.error("set-assemblyai-key: no key on stdin");
    process.exit(1);
  }
  try {
    await createSecrets().set(ASSEMBLYAI_KEY, key);
    console.log("set-assemblyai-key: saved to the OS keychain");
  } catch (error) {
    console.error(`set-assemblyai-key: ${(error as Error).message}`);
    process.exit(1);
  }
}
