/**
 * C24b：浏览器里压缩图片 + 取主色（不加任何依赖，只用 canvas）。
 * 纯函数（尺寸计算 / 主色 / 是否需要重试）单独导出，方便单测。
 */

export const ITEM_MAX_EDGE = 800;
export const COVER_MAX_EDGE = 1600;
export const DEFAULT_QUALITY = 0.75;
export const RETRY_QUALITY = 0.55;
/** 压完超过 300 KB 再压一次 */
export const TARGET_BYTES = 300 * 1024;
/** 服务器上限（data URL 字符数），与 API 一致 */
export const MAX_DATA_URL_CHARS = 400_000;

/** 长边不超过 maxEdge，等比缩放；小图不放大。 */
export function fitSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** data URL 解码后大约多少字节 */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

export function needsRetry(dataUrl: string): boolean {
  return dataUrlBytes(dataUrl) > TARGET_BYTES;
}

function hex2(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

/**
 * RGBA 像素 → 主色 `#rrggbb`：按 4 bit 量化分桶取最多的桶，再取桶内平均；
 * 跳过透明像素。没有像素时返回 null。
 */
export function dominantColor(pixels: ArrayLike<number>): string | null {
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const r = pixels[index]!;
    const g = pixels[index + 1]!;
    const b = pixels[index + 2]!;
    const a = pixels[index + 3]!;
    if (a < 128) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }
  let best: { count: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) best = bucket;
  }
  if (!best) return null;
  return `#${hex2(best.r / best.count)}${hex2(best.g / best.count)}${hex2(best.b / best.count)}`;
}

export type CompressedImage = { dataUrl: string; color: string | null };

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读不出来"));
    };
    image.src = url;
  });
}

/** 浏览器里压缩成 jpeg data URL（菜品 800px、头图 1600px），并取主色。 */
export async function compressImage(file: Blob, kind: "item" | "cover" = "item"): Promise<CompressedImage> {
  if (!/^image\//.test(file.type)) throw new Error("只支持图片文件");
  const image = await loadImage(file);
  const size = fitSize(image.naturalWidth, image.naturalHeight, kind === "cover" ? COVER_MAX_EDGE : ITEM_MAX_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器不支持 canvas");
  context.drawImage(image, 0, 0, size.width, size.height);

  let dataUrl = canvas.toDataURL("image/jpeg", DEFAULT_QUALITY);
  if (needsRetry(dataUrl)) {
    dataUrl = canvas.toDataURL("image/jpeg", RETRY_QUALITY);
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) throw new Error("图片压缩后仍太大，请换一张小一点的");

  // 主色：缩到 32×32 取样
  const sample = document.createElement("canvas");
  sample.width = 32;
  sample.height = 32;
  const sampleContext = sample.getContext("2d");
  let color: string | null = null;
  if (sampleContext) {
    sampleContext.drawImage(image, 0, 0, 32, 32);
    color = dominantColor(sampleContext.getImageData(0, 0, 32, 32).data);
  }
  return { dataUrl, color };
}
