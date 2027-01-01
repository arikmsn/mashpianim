// Browser-side preparation of a picture before it goes through one of our image API routes (product image,
// avatar, business logo).
//
// Why: Vercel rejects a function request body above 4.5 MB with 413 FUNCTION_PAYLOAD_TOO_LARGE before our code
// runs, so a 6 MB phone photo never reached the server's own "too big" check — a business hit this twice on
// 2026-12-31 while adding a product (STATUS item 30). The picture is sniffed, decoded and, when needed, downscaled
// here (to a JPEG, or to a PNG when a PNG still fits the target), so what gets uploaded is always small. The maths and the messages are pure (unit-tested);
// only prepareImageForUpload touches the DOM.
import { detectImageType, formatMb } from "./uploads.ts";

// What we aim for after downscaling — far below MAX_IMAGE_BYTES and Vercel's 4.5 MB
export const IMAGE_UPLOAD_TARGET_BYTES = Math.round(1.5 * 1024 * 1024);
// Longest side after downscaling; product cards and the product page never show more
export const IMAGE_MAX_SIDE = 1600;
// The biggest file we even try to decode (a camera JPEG is 5–12 MB; nothing legitimate is 30 MB)
export const IMAGE_INPUT_HARD_CAP_BYTES = 30 * 1024 * 1024;
// Re-encode attempts, largest first; the first result under the target wins
export const IMAGE_ENCODE_LADDER: readonly { side: number; quality: number }[] = [
  { side: 1600, quality: 0.85 },
  { side: 1600, quality: 0.75 },
  { side: 1280, quality: 0.72 },
  { side: 1024, quality: 0.7 },
];

export type ImageKind = "jpeg" | "png" | "webp" | "heic" | "gif" | "svg" | "unknown";

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return Array.from(bytes.slice(from, to))
    .map((c) => String.fromCharCode(c))
    .join("");
}

// Recognises the picture by its first bytes (the name only breaks a tie for HEIC, whose brands vary)
export function sniffImageKind(bytes: Uint8Array, fileName = ""): ImageKind {
  const known = detectImageType(bytes);
  if (known === "image/jpeg") return "jpeg";
  if (known === "image/png") return "png";
  if (known === "image/webp") return "webp";
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12).toLowerCase();
    if (["heic", "heix", "hevc", "hevx", "heif", "mif1", "msf1"].includes(brand)) return "heic";
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "GIF8") return "gif";
  const head = ascii(bytes, 0, Math.min(bytes.length, 64)).trimStart();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "svg";
  if (/\.hei[cf]$/i.test(fileName)) return "heic";
  return "unknown";
}

// Scales a box down so its longest side is at most maxSide; never scales up
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { width: w, height: h };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// A picture the server would accept as it is needs no re-encoding (and keeps its original quality)
export function needsReencode(kind: ImageKind, size: number, width: number, height: number): boolean {
  if (kind !== "jpeg" && kind !== "png" && kind !== "webp") return true;
  if (size > IMAGE_UPLOAD_TARGET_BYTES) return true;
  return Math.max(width, height) > IMAGE_MAX_SIDE;
}

export const IMAGE_MESSAGES = {
  heic:
    "זו תמונת HEIC (ברירת המחדל באייפון) והדפדפן הזה לא מצליח לקרוא אותה. שמרו אותה כ-JPG, או צלמו צילום מסך שלה, ובחרו שוב. מה שמילאתם בטופס נשאר.",
  unreadable: "לא הצלחנו לקרוא את הקובץ כתמונה. בחרו קובץ JPG, PNG או WebP. מה שמילאתם בטופס נשאר.",
  cannotShrink: `לא הצלחנו להקטין את התמונה מתחת ל-${formatMb(IMAGE_UPLOAD_TARGET_BYTES)}MB. נסו תמונה אחרת או צילום מסך שלה.`,
  encodeFailed: "הדפדפן לא הצליח לעבד את התמונה. נסו תמונה אחרת או דפדפן אחר.",
  tooBigToTry: (bytes: number) => `הקובץ גדול מאוד (${formatMb(bytes)}MB). בחרו תמונה קטנה יותר.`,
};

// The only check that runs before decoding: a file we won't even try to open
export function imageInputProblem(size: number): string | null {
  return size > IMAGE_INPUT_HARD_CAP_BYTES ? IMAGE_MESSAGES.tooBigToTry(size) : null;
}

function withExtension(name: string, ext: string): string {
  const base = (name || "image").replace(/\.[^.]+$/, "");
  return `${base || "image"}.${ext}`;
}
export function jpegFileName(name: string): string {
  return withExtension(name, "jpg");
}
export function pngFileName(name: string): string {
  return withExtension(name, "png");
}

export interface PreparedImage {
  ok: true;
  file: File;
  originalBytes: number;
  bytes: number;
  width: number;
  height: number;
  reencoded: boolean;
}
export type PrepareResult = PreparedImage | { ok: false; error: string };

// "0.8MB" from a megabyte up, "320 KB" below it (a 20 KB file must not read as "0.0MB")
export function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${formatMb(bytes)}MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function describePreparedImage(p: PreparedImage): string {
  if (!p.reencoded) return `התמונה מוכנה להעלאה (${sizeLabel(p.bytes)})`;
  // Re-encoded for its size or its format but not actually smaller (a tiny oversized PNG, say): "adjusted", not "shrunk"
  if (p.bytes >= p.originalBytes) return `התמונה הותאמה להעלאה (${sizeLabel(p.bytes)})`;
  return `התמונה הוקטנה מ-${sizeLabel(p.originalBytes)} ל-${sizeLabel(p.bytes)} ומוכנה להעלאה`;
}

// DOM part: decodes the file (the browser applies the EXIF orientation) and keeps it as it is when the server would
// take it. Otherwise it is redrawn at ladder size: a PNG (a logo, a cut-out) is tried as a PNG first, so it keeps its
// transparency and crisp edges whenever the downscaled PNG fits the target; everything else — and a PNG that is
// still too big — goes onto a white canvas (transparency would turn black) and out as a JPEG, stepping down the
// ladder until the result is under the target.
export async function prepareImageForUpload(file: File): Promise<PrepareResult> {
  const hard = imageInputProblem(file.size);
  if (hard) return { ok: false, error: hard };

  let kind: ImageKind = "unknown";
  try {
    kind = sniffImageKind(new Uint8Array(await file.slice(0, 64).arrayBuffer()), file.name);
  } catch {
    // unreadable head — the decode below decides
  }
  if (kind === "svg") return { ok: false, error: IMAGE_MESSAGES.unreadable };

  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    try {
      await img.decode();
    } catch {
      return { ok: false, error: kind === "heic" ? IMAGE_MESSAGES.heic : IMAGE_MESSAGES.unreadable };
    }
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) return { ok: false, error: IMAGE_MESSAGES.unreadable };

    if (!needsReencode(kind, file.size, width, height)) {
      return { ok: true, file, originalBytes: file.size, bytes: file.size, width, height, reencoded: false };
    }

    const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    const prepared = (blob: Blob, name: string, type: string, dims: { width: number; height: number }): PreparedImage => ({
      ok: true,
      file: new File([blob], name, { type }),
      originalBytes: file.size,
      bytes: blob.size,
      width: dims.width,
      height: dims.height,
      reencoded: true,
    });
    let pngTried = kind !== "png";
    for (const step of IMAGE_ENCODE_LADDER) {
      const dims = fitWithin(width, height, step.side);
      const canvas = document.createElement("canvas");
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { ok: false, error: IMAGE_MESSAGES.encodeFailed };
      // A 2–3× reduction in one pass needs the better resampler, or textures and package text alias
      ctx.imageSmoothingQuality = "high";
      if (!pngTried) {
        pngTried = true;
        ctx.drawImage(img, 0, 0, dims.width, dims.height);
        const png = await encode(canvas, "image/png");
        if (png && png.size <= IMAGE_UPLOAD_TARGET_BYTES) return prepared(png, pngFileName(file.name), "image/png", dims);
        ctx.clearRect(0, 0, dims.width, dims.height);
      }
      // JPEG has no alpha channel: white goes under the picture first
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, dims.width, dims.height);
      ctx.drawImage(img, 0, 0, dims.width, dims.height);
      const blob = await encode(canvas, "image/jpeg", step.quality);
      if (!blob) return { ok: false, error: IMAGE_MESSAGES.encodeFailed };
      if (blob.size <= IMAGE_UPLOAD_TARGET_BYTES) return prepared(blob, jpegFileName(file.name), "image/jpeg", dims);
    }
    return { ok: false, error: IMAGE_MESSAGES.cannotShrink };
  } finally {
    URL.revokeObjectURL(url);
  }
}
