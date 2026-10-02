import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
  },
  // Next 的 tsconfig 里 jsx 是 "preserve"，这里不显式设成 automatic 会报 JSX 错
  esbuild: { jsx: "automatic" },
});
