import { z } from "zod";

import { defineTool } from "../tool";

// A minimal read-only tool for tests.
export const appInfoTool = defineTool({
  name: "app_info",
  description: "The app's name and version.",
  parameters: z.object({}),
  effect: "read",
  tier: "auto",
  outputSchema: z.object({ name: z.string(), version: z.string() }),
  execute: async () => ({ name: "ummea", version: "0.0.0" }),
});
