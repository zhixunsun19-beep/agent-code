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
/** 只收 jpg / webp 原图（png、gif、svg 等一律拒绝，不在浏览器里偷偷转码） */
export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/webp"] as const;
export const IMAGE_ACCEPT = ALLOWED_IMAGE_TYPES.join(",");

export function isAllowedImageType(type: string): boolean {
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(type.toLowerCase());
}

/** 看文件头：jpg = FF D8 FF；webp = "RIFF" ???? "WEBP"（png 改了扩展名也认得出来） */
export function sniffImageType(head: Uint8Array): "image/jpeg" | "image/webp" | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  if (head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

async function readHead(file: Blob): Promise<Uint8Array> {
  const part = file.slice(0, 12);
  const buffer =
    typeof part.arrayBuffer === "function"
      ? await part.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(new Error("读取图片失败"));
          reader.readAsArrayBuffer(part);
        });
  return new Uint8Array(buffer);
}

export async function compressImage(file: Blob, kind: "item" | "cover" = "item"): Promise<CompressedImage> {
  if (!isAllowedImageType(file.type)) throw new Error("只支持 JPG / WebP 图片");
  if (!sniffImageType(await readHead(file))) throw new Error("只支持 JPG / WebP 图片");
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

/* ---------------- C26a：店铺 Logo（单独一套，不放宽上面菜品图 / 头图的规则） ---------------- */

/** Logo 允许 png / jpg / webp（不收 svg、gif） */
export const LOGO_ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const LOGO_ACCEPT = LOGO_ALLOWED_TYPES.join(",");
/** 选中的原文件超过 5 MB 直接拒绝，不去解码 */
export const LOGO_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Logo 只在 24–48px 的小圆里用，缩到 256px 足够 */
export const LOGO_MAX_EDGE = 256;

export function isAllowedLogoType(type: string): boolean {
  return (LOGO_ALLOWED_TYPES as readonly string[]).includes(type.toLowerCase());
}

/** 看文件头：png = 89 50 4E 47 0D 0A 1A 0A；jpg = FF D8 FF；webp = "RIFF" ???? "WEBP" */
export function sniffLogoType(head: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (head.length >= 8 && png.every((byte, i) => head[i] === byte)) return "image/png";
  return sniffImageType(head);
}

/** 浏览器里把 Logo 缩小；png 保持 png（保留透明），其他转 jpeg。 */
export async function compressLogo(file: Blob): Promise<{ dataUrl: string }> {
  if (!isAllowedLogoType(file.type)) throw new Error("Logo 只支持 PNG / JPG / WebP 图片");
  if (file.size > LOGO_MAX_FILE_BYTES) throw new Error("图片太大了（超过 5MB），请换一张小一点的");
  const sniffed = sniffLogoType(await readHead(file));
  if (!sniffed) throw new Error("Logo 只支持 PNG / JPG / WebP 图片");
  const image = await loadImage(file);
  const size = fitSize(image.naturalWidth, image.naturalHeight, LOGO_MAX_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器不支持 canvas");
  context.drawImage(image, 0, 0, size.width, size.height);
  const dataUrl =
    sniffed === "image/png" ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", DEFAULT_QUALITY);
  if (dataUrl.length > MAX_DATA_URL_CHARS) throw new Error("图片压缩后仍太大，请换一张小一点的");
  return { dataUrl };
}
