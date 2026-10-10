import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 这个包下几个测试文件都会临时建码（比如 admin.test.ts），而批量 zip 的断言要求
    // 「恰好只有种子里那 10 个可用的码」。并发跑的话可能数到别人临时建的码，
    // 所以这里让测试文件一个接一个跑。根目录的 pnpm test 本来就是包与包串行的，不用改。
    fileParallelism: false,
    // 测试只跑在独立的 agentcode_test 库上（见 scripts/test），不碰开发库
    globalSetup: ["../../scripts/test/vitest-global-setup.ts"],
    setupFiles: ["../../scripts/test/vitest-setup-env.ts"],
  },
});
