// Upload limits and content checks shared by the browser (pre-flight) and the API routes (enforcement).
// No framework imports so it can be unit-tested.
//
// MAX_VIDEO_MB is the limit users see. It must never exceed what Storage actually accepts:
//   * Supabase Free plan: 50 MB per file (hard cap, regardless of bucket settings)
//   * Supabase Pro: the project-wide upload limit set in Dashboard → Storage → Settings
// The `videos` bucket is already configured for 150 MB (migration 009); after upgrading to Pro and raising
// the project limit, set this to 150 (≈ 2 minutes of 1080p phone video).

// 2026-11-10 01:20: Supabase Pro + the project-wide Storage limit raised to 150 MB by the owner (a 51 MB probe
// upload was accepted); the `videos` bucket allows 150 MB too (migration 009). About 2 minutes of 1080p.
export const MAX_VIDEO_MB = 150;
export const MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024;
// Vercel refuses a function request body above 4.5 MB with 413 FUNCTION_PAYLOAD_TOO_LARGE before our code runs (a business
// hit it twice on 2026-12-31 with a product photo), so the cap users see must stay below that. The browser downsizes
// pictures to about 1.5 MB before uploading (lib/image-prep.ts); this is the server-side backstop.
export const MAX_IMAGE_MB = 4;
export const MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024;

export const VIDEO_MIME_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v", "video/3gpp"] as const;
export const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageMime = (typeof IMAGE_MIME_TYPES)[number];

export function formatMb(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1);
}

// Browsers sometimes report an empty type; Storage then validates the content-type we send instead.
export function isAllowedVideoType(type: unknown): boolean {
  if (typeof type !== "string" || type === "") return true;
  return (VIDEO_MIME_TYPES as readonly string[]).includes(type.toLowerCase());
}

// Hebrew message explaining why a video can't be uploaded, or null when it can.
export function videoFileProblem(file: { size: number; type: string }): string | null {
  if (!isAllowedVideoType(file.type)) {
    return "פורמט הסרטון לא נתמך. העלו MP4, MOV או WebM.";
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return `הסרטון גדול מדי (${formatMb(file.size)}MB). הגודל המקסימלי כרגע הוא ${MAX_VIDEO_MB}MB. קצרו את הסרטון או הורידו את הרזולוציה (720p מספיק).`;
  }
  return null;
}

// Identifies an image by its magic bytes (client-provided MIME types and file names are not trusted)
export function detectImageType(bytes: Uint8Array): ImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function extensionForImage(mime: ImageMime): "jpg" | "png" | "webp" {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

// Maps a failed direct-to-Storage upload to a message the user can act on
export function storageUploadErrorMessage(status: number, body: string): string {
  const text = (body || "").toLowerCase();
  if (status === 413 || text.includes("payload too large") || text.includes("maximum allowed size") || text.includes("exceeded")) {
    return `הקובץ גדול מהמותר. הגודל המקסימלי הוא ${MAX_VIDEO_MB}MB.`;
  }
  if (status === 415 || text.includes("mime type") || text.includes("not supported")) {
    return "פורמט הקובץ לא נתמך. העלו MP4, MOV או WebM.";
  }
  if (status === 401 || status === 403) {
    return "ההרשאה פגה. התחברו מחדש ונסו שוב.";
  }
  if (status === 409 || text.includes("already exists")) {
    return "קובץ בשם זה כבר קיים. נסו שוב.";
  }
  return "שגיאה בהעלאת הקובץ. נסו שוב.";
}

// Maps a failed upload through our image API routes (products/upload-image, profile/upload-avatar) to a message the
// user can act on. A 413 comes from Vercel itself, without our JSON body, when the request exceeds its 4.5 MB cap.
export function imageUploadErrorMessage(status: number, serverError?: unknown): string {
  if (status === 502 || status === 503 || status === 504) return "השירות לא זמין כרגע. נסו שוב בעוד רגע.";
  if (typeof serverError === "string" && serverError.trim()) return serverError;
  if (status === 413) return `התמונה גדולה מדי לשליחה (המגבלה ${MAX_IMAGE_MB}MB). בחרו תמונה קטנה יותר או צילום מסך שלה.`;
  if (status === 401 || status === 403) return "ההרשאה פגה. התחברו מחדש ונסו שוב.";
  return "שגיאה בהעלאת התמונה. נסו שוב.";
}

// --- Codec pre-flight (owner, 2026-11-18) -----------------------------------------------------------------
// A creator's clip was "really slow": it was HEVC (H.265), the iPhone default ("High Efficiency"), which Windows
// Chrome without the HEVC extension, Firefox and older Android phones cannot decode at all — the business sees a
// black card. MP4/MOV files are a tree of boxes tagged with four ASCII characters; the sample entry inside the
// moov box names the codec: avc1 / avc3 = H.264 (plays everywhere), hvc1 / hev1 = HEVC. The moov box is usually
// at the front of a phone recording and sometimes at the end, so the check reads both ends of the file.
export const CODEC_SCAN_HEAD_BYTES = 4 * 1024 * 1024;
export const CODEC_SCAN_TAIL_BYTES = 1024 * 1024;

export interface VideoCodecHints {
  avc: boolean; // H.264
  hevc: boolean; // H.265
  moov: boolean; // the index box was seen at all
}

export function detectVideoCodecHints(...chunks: Uint8Array[]): VideoCodecHints {
  const decoder = new TextDecoder("latin1");
  const text = chunks.map((c) => decoder.decode(c)).join("\u0000");
  return {
    avc: text.includes("avc1") || text.includes("avc3"),
    hevc: text.includes("hvc1") || text.includes("hev1"),
    moov: text.includes("moov"),
  };
}

export const HEVC_PROBLEM =
  "הסרטון מקודד ב-HEVC (H.265, ההגדרה ״יעילות גבוהה״ באייפון) — חלק מהמחשבים והטלפונים לא מנגנים אותו, והעסקים יראו מסך שחור. " +
  "ייצאו את הסרטון כ-MP4 רגיל (H.264) והעלו שוב. לצילומים הבאים: הגדרות ← מצלמה ← פורמטים ← ״תאימות מרבית״.";

export function videoCodecProblem(hints: VideoCodecHints): string | null {
  return hints.hevc && !hints.avc ? HEVC_PROBLEM : null;
}

// Reads both ends of the file in the browser; null when the file looks fine or cannot be read (a reading error
// never blocks an upload)
export async function videoFileCodecProblem(file: Blob): Promise<string | null> {
  try {
    const head = new Uint8Array(await file.slice(0, CODEC_SCAN_HEAD_BYTES).arrayBuffer());
    const tail =
      file.size > CODEC_SCAN_HEAD_BYTES
        ? new Uint8Array(await file.slice(Math.max(CODEC_SCAN_HEAD_BYTES, file.size - CODEC_SCAN_TAIL_BYTES)).arrayBuffer())
        : new Uint8Array(0);
    return videoCodecProblem(detectVideoCodecHints(head, tail));
  } catch {
    return null;
  }
}
