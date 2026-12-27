// Test stand-in for Claude Code's `auth` commands, run with `bun`. Keeps its state in
// CLAUDE_CONFIG_DIR and records the env it saw there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const configDir = process.env.CLAUDE_CONFIG_DIR ?? "";
const stateFile = join(configDir, "fake-auth.json");
const watched = [
  "CLAUDE_CONFIG_DIR",
  "DISABLE_AUTOUPDATER",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "NODE_OPTIONS",
  "UMMEA_KEEP",
];
writeFileSync(
  join(configDir, "env-seen.json"),
  JSON.stringify(Object.fromEntries(watched.map((key) => [key, process.env[key] ?? null]))),
);

const state = (): { loggedIn: boolean } =>
  existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { loggedIn: false };
const args = process.argv.slice(2).join(" ");

if (args === "auth status --json") {
  if (process.env.FAKE_STATUS === "garbage") {
    console.log("not json");
    console.error("Config file is corrupt.");
    process.exit(1);
  }
  const { loggedIn } = state();
  console.log(
    JSON.stringify({
      loggedIn,
      authMethod: loggedIn ? "claude.ai" : "none",
      email: loggedIn ? "owner@example.com" : undefined,
      subscriptionType: loggedIn ? "max" : undefined,
      accessToken: loggedIn ? "fake-token-123" : undefined,
    }),
  );
  process.exit(loggedIn ? 0 : 1);
} else if (args === "auth login --claudeai") {
  console.log("Opening browser to sign in…");
  // FAKE_LOGIN=no-link: stall before the link; FAKE_LOGIN=hang: never answer a code;
  // FAKE_LOGIN=die: exit soon after the link, without reading a code;
  // FAKE_LOGIN=reprompt: answer a code with a blank line, then an error and a new prompt in one write.
  if (process.env.FAKE_LOGIN === "no-link") await new Promise(() => {});
  console.log(
    "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=s1",
  );
  if (process.env.FAKE_LOGIN === "die") setTimeout(() => process.exit(1), 100);
  process.stdout.write("Paste code here if prompted > ");
  for await (const line of console) {
    if (process.env.FAKE_LOGIN === "hang") continue;
    if (process.env.FAKE_LOGIN === "reprompt") {
      process.stderr.write("\n");
      await Bun.sleep(100);
      process.stderr.write(
        "\x1b[31mInvalid code. Try again.\x1b[0m\nPaste code here if prompted > ",
      );
      continue;
    }
    if (line.trim() === "good-code") {
      writeFileSync(stateFile, JSON.stringify({ loggedIn: true }));
      console.log("Login successful.");
      process.exit(0);
    }
    // Real Claude Code re-prompts, still running, when the pasted code is malformed.
    if (!line.includes("#")) {
      console.error(
        "That doesn't look like the full code. Copy all of it, including the # in the middle.",
      );
      continue;
    }
    console.error("OAuth error: Invalid code");
    process.exit(1);
  }
  process.exit(1);
} else if (args === "auth logout") {
  writeFileSync(stateFile, JSON.stringify({ loggedIn: false }));
  console.log("Successfully logged out from your Anthropic account.");
} else {
  console.error(`fake claude: unknown command ${args}`);
  process.exit(2);
}
