import { describe, expect, it } from "vitest";

import {
  EMBEDDING_DIMS,
  FAKE_EMBEDDING_MODEL,
  createEmbeddingProviderFromEnv,
  createFakeEmbeddingProvider,
} from "../src/index";

describe("C34e：假 embedding", () => {
  it("输出长度 512，同一句话两次完全一致", async () => {
    const provider = createFakeEmbeddingProvider();
    expect(provider.provider).toBe("fake");
    expect(provider.modelName).toBe(FAKE_EMBEDDING_MODEL);
    const a = await provider.embed("带小孩想喝奶茶");
    const b = await provider.embed("带小孩想喝奶茶");
    expect(a).toHaveLength(EMBEDDING_DIMS);
    expect(b).toEqual(a);
    const other = await provider.embed("随便看看");
    expect(other).toHaveLength(EMBEDDING_DIMS);
    expect(other).not.toEqual(a);
  });

  it("默认 EMBEDDING_PROVIDER 走假实现，不加载真实模型", async () => {
    const provider = await createEmbeddingProviderFromEnv({ EMBEDDING_PROVIDER: "fake" });
    expect(provider.provider).toBe("fake");
    const vector = await provider.embed("hi");
    expect(vector).toHaveLength(512);
  });
});
