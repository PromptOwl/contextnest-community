import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.js";

// `npm run load:surfaces`: only the load test, one file, long timeouts, all output shown.
export default mergeConfig(
  { ...base, test: { ...base.test, exclude: base.test?.exclude?.filter((p) => p !== "test/load/**") } },
  defineConfig({
    test: {
      include: ["test/load/**/*.test.ts"],
      testTimeout: 3_600_000,
      hookTimeout: 600_000,
      silent: false,
      reporters: ["default"],
    },
  }),
);
