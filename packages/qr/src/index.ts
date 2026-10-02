import JSZip from "jszip";
import * as QRCode from "qrcode";

/** 拼扫码链接：去掉 baseUrl 末尾多余的 "/"，再接 "/a/" + codeId */
export function buildCodeUrl(baseUrl: string, codeId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/a/${codeId}`;
}

/** 把一段文字生成 PNG：宽 600 像素、四周留白 4 格、容错级别 M */
export async function generateQrPng(text: string): Promise<Buffer> {
  return QRCode.toBuffer(text, {
    type: "png",
    width: 600,
    margin: 4,
    errorCorrectionLevel: "M",
  });
}

/** zip 里的文件名：桌号是纯数字的补成两位；不是纯数字就原样；没绑桌用「未绑桌」 */
export function qrFileName(tableLabel: string | null, codeId: string): string {
  if (tableLabel === null) {
    return `未绑桌_${codeId}.png`;
  }

  const label = /^\d+$/.test(tableLabel) ? tableLabel.padStart(2, "0") : tableLabel;
  return `桌${label}_${codeId}.png`;
}

/** 把多张图打成一个 zip */
export async function buildQrZip(files: Array<{ name: string; png: Buffer }>): Promise<Buffer> {
  const zip = new JSZip();

  for (const file of files) {
    zip.file(file.name, file.png);
  }

  return zip.generateAsync({ type: "nodebuffer" });
}
