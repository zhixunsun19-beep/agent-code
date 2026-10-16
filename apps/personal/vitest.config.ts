import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next 的 tsconfig 里 jsx 是 "preserve"，这里显式设成 automatic（和 admin 一致）
  esbuild: { jsx: "automatic" },
});
