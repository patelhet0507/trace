import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Browser test files launch real Chrome. Running them in parallel with
    // each other (or with many other workers) is flaky on constrained
    // machines, so the extension suite runs files sequentially.
    fileParallelism: false,
  },
});
