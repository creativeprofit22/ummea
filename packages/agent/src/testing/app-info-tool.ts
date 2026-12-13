import { z } from "zod";

import { defineTool } from "../tool";

// The single read-only tool AGENT-1 allows, for tests only.
export const appInfoTool = defineTool({
  name: "app_info",
  description: "The app's name and version.",
  parameters: z.object({}),
  effect: "read",
  tier: "auto",
  outputSchema: z.object({ name: z.string(), version: z.string() }),
  execute: async () => ({ name: "ummea", version: "0.0.0" }),
});
