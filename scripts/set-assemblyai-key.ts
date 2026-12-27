// Saves the AssemblyAI key to the OS keychain until a settings screen exists.
// Usage: bun scripts/set-assemblyai-key.ts, paste the key, then press Enter and Ctrl+Z (Ctrl+D on macOS/Linux).
// Reads stdin, never argv, so the key stays out of shell history.
import { createProviderKeys, createSecrets } from "../apps/desktop/src/bun/secrets";

if (import.meta.main) {
  const key = (await Bun.stdin.text()).trim();
  if (!key) {
    console.error("set-assemblyai-key: no key on stdin");
    process.exit(1);
  }
  const log = (line: string) => console.log(`set-assemblyai-key: ${line}`);
  try {
    // Same path as the app: shape check, save, then an online check; messages never hold the key.
    const { status } = await createProviderKeys({ secrets: createSecrets(), log }).set(
      "assemblyai",
      key,
    );
    log(`status ${status}`);
    if (status !== "ok") process.exit(1);
  } catch (error) {
    console.error(`set-assemblyai-key: ${(error as Error).message}`);
    process.exit(1);
  }
}
