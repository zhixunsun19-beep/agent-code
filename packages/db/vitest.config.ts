import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 测试只跑在独立的 agentcode_test 库上（见 scripts/test），不碰开发库
    globalSetup: ["../../scripts/test/vitest-global-setup.ts"],
    setupFiles: ["../../scripts/test/vitest-setup-env.ts"],
  },
});
