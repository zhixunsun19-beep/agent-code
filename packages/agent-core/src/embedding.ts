import { createHash } from "node:crypto";

export const EMBEDDING_DIMS = 512;
export const FAKE_EMBEDDING_MODEL = "fake-hash-512";
export const TRANSFORMERS_EMBEDDING_MODEL = "bge-small-zh-v1.5@fp32";
export const TRANSFORMERS_MODEL_ID = "Xenova/bge-small-zh-v1.5";
export const EMBEDDING_TOKEN_WARN_LIMIT = 510;

export type EmbeddingProviderName = "fake" | "transformers";

export type EmbeddingProvider = {
  readonly provider: EmbeddingProviderName;
  readonly modelName: string;
  readonly dims: number;
  embed(text: string): Promise<number[]>;
  countTokens(text: string): Promise<number>;
};

function l2Normalize(values: number[]): number[] {
  let sum = 0;
  for (const value of values) {
    sum += value * value;
  }
  const norm = Math.sqrt(sum) || 1;
  return values.map((value) => value / norm);
}

/**
 * CI / 测试用假向量：按文本 sha256 展开成 512 维，同一句话永远一样。
 * 不联网、不读模型文件。
 */
export function createFakeEmbeddingProvider(): EmbeddingProvider {
  return {
    provider: "fake",
    modelName: FAKE_EMBEDDING_MODEL,
    dims: EMBEDDING_DIMS,
    async embed(text: string): Promise<number[]> {
      const digest = createHash("sha256").update(text, "utf8").digest();
      const values: number[] = [];
      for (let i = 0; i < EMBEDDING_DIMS; i++) {
        const byte = digest[i % digest.length]!;
        const mix = digest[(i + 13) % digest.length]!;
        values.push(((byte ^ mix ^ (i * 17 + text.length)) % 256) / 127.5 - 1);
      }
      return l2Normalize(values);
    },
    async countTokens(text: string): Promise<number> {
      return [...text].length;
    },
  };
}

type FeatureExtractor = (
  text: string,
  options: { pooling: "cls"; normalize: boolean },
) => Promise<{ data: Float32Array | number[] }>;

let transformersSingleton: Promise<EmbeddingProvider> | null = null;
let transformersQueue: Promise<unknown> = Promise.resolve();

function enqueueSerial<T>(work: () => Promise<T>): Promise<T> {
  const run = transformersQueue.then(work, work);
  transformersQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * 本地 transformers.js fp32：进程内只加载一份模型，一次只算一句。
 * CI 禁止走这条路径（不要下载真实模型）。
 */
export function createTransformersEmbeddingProvider(): Promise<EmbeddingProvider> {
  if (!transformersSingleton) {
    transformersSingleton = (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowLocalModels = true;
      const extractor = (await pipeline("feature-extraction", TRANSFORMERS_MODEL_ID, {
        dtype: "fp32",
      })) as FeatureExtractor;
      const tokenizer = (
        extractor as unknown as { tokenizer?: { encode: (text: string) => Promise<unknown> | unknown } }
      ).tokenizer;

      return {
        provider: "transformers" as const,
        modelName: TRANSFORMERS_EMBEDDING_MODEL,
        dims: EMBEDDING_DIMS,
        embed(text: string): Promise<number[]> {
          return enqueueSerial(async () => {
            const output = await extractor(text, { pooling: "cls", normalize: true });
            const data = Array.from(output.data);
            if (data.length !== EMBEDDING_DIMS) {
              throw new Error(
                `embedding dim mismatch: expected ${EMBEDDING_DIMS}, got ${data.length}`,
              );
            }
            return data;
          });
        },
        async countTokens(text: string): Promise<number> {
          if (!tokenizer?.encode) {
            return [...text].length;
          }
          const encoded = await tokenizer.encode(text);
          if (Array.isArray(encoded)) return encoded.length;
          if (encoded && typeof encoded === "object" && "length" in encoded) {
            return Number((encoded as { length: number }).length);
          }
          return [...text].length;
        },
      };
    })();
  }
  return transformersSingleton;
}

export function createEmbeddingProviderFromEnv(
  env: Record<string, string | undefined>,
): EmbeddingProvider | Promise<EmbeddingProvider> {
  const provider = (env.EMBEDDING_PROVIDER ?? "fake").trim() || "fake";
  if (provider === "" || provider === "fake") {
    return createFakeEmbeddingProvider();
  }
  if (provider === "transformers") {
    return createTransformersEmbeddingProvider();
  }
  throw new Error("EMBEDDING_PROVIDER 只能是 fake 或 transformers");
}
