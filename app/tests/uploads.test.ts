import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  HEVC_PROBLEM,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_MB,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_MB,
  detectImageType,
  detectVideoCodecHints,
  extensionForImage,
  imageUploadErrorMessage,
  isAllowedVideoType,
  storageUploadErrorMessage,
  videoCodecProblem,
  videoFileProblem,
} from "../src/lib/uploads.ts";
import { parseTimelines, DEFAULT_TIMELINES } from "../src/lib/settings.ts";

// MP4-like bytes: a few boxes with the given sample-entry tag inside a moov box
function mp4Bytes(codecTag: string | null, extra = ""): Uint8Array {
  const text = `\u0000\u0000\u0000ftypisom\u0000\u0000\u0000isomiso2${codecTag ? `mp41\u0000\u0000\u0000moov\u0000\u0000\u0000mvhd\u0000\u0000\u0000\u0000stsd\u0000\u0000\u0000${codecTag}` : ""}${extra}\u0000\u0000\u0000mdat${"ÿ".repeat(64)}`;
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
}

describe("codec pre-flight (owner, 2026-11-18: an iPhone HEVC clip that never played)", () => {
  test("HEVC without an H.264 track is refused with the iPhone instructions", () => {
    const hints = detectVideoCodecHints(mp4Bytes("hvc1"));
    assert.deepEqual(hints, { avc: false, hevc: true, moov: true });
    assert.equal(videoCodecProblem(hints), HEVC_PROBLEM);
    assert.ok(HEVC_PROBLEM.includes("תאימות מרבית"));
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes("hev1"))), HEVC_PROBLEM);
  });
  test("H.264 passes, and so does a file whose index could not be read", () => {
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes("avc1"))), null);
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes("avc3"))), null);
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes(null))), null, "no sample entry seen → not our call");
    // The tags may sit in the tail chunk (moov at the end of the file)
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes(null), mp4Bytes("hvc1"))), HEVC_PROBLEM);
    assert.equal(videoCodecProblem(detectVideoCodecHints(mp4Bytes("hvc1"), mp4Bytes("avc1"))), null, "both tracks present → plays");
  });
});

describe("video pre-flight", () => {
  test("accepts common phone formats and unknown (empty) types", () => {
    for (const t of ["video/mp4", "video/quicktime", "video/webm", "VIDEO/MP4", ""]) assert.equal(isAllowedVideoType(t), true, t);
    for (const t of ["image/png", "application/octet-stream", "video/x-matroska"]) assert.equal(isAllowedVideoType(t), false, t);
  });

  test("size limit is reported in Hebrew with the cap", () => {
    assert.equal(videoFileProblem({ size: MAX_VIDEO_BYTES, type: "video/mp4" }), null);
    const msg = videoFileProblem({ size: MAX_VIDEO_BYTES + 1, type: "video/mp4" });
    assert.ok(msg && msg.includes(`${MAX_VIDEO_MB}MB`));
    assert.match(videoFileProblem({ size: 10, type: "image/png" }) || "", /פורמט/);
  });
});

describe("image sniffing", () => {
  test("recognises JPEG, PNG and WebP by magic bytes", () => {
    assert.equal(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
    assert.equal(detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
    const webp = new Uint8Array(16);
    [0x52, 0x49, 0x46, 0x46].forEach((b, i) => (webp[i] = b));
    [0x57, 0x45, 0x42, 0x50].forEach((b, i) => (webp[8 + i] = b));
    assert.equal(detectImageType(webp), "image/webp");
  });

  test("rejects anything else, including renamed executables and SVG", () => {
    assert.equal(detectImageType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00])), null); // MZ
    assert.equal(detectImageType(new TextEncoder().encode("<svg xmlns=")), null);
    assert.equal(detectImageType(new Uint8Array([])), null);
  });

  test("extension follows the detected type, not the file name", () => {
    assert.equal(extensionForImage("image/jpeg"), "jpg");
    assert.equal(extensionForImage("image/png"), "png");
    assert.equal(extensionForImage("image/webp"), "webp");
  });
});

describe("image upload limits (owner, 2026-12-31: a product photo was refused by Vercel, not by us)", () => {
  test("the cap users see stays below Vercel's 4.5 MB function body limit", () => {
    assert.ok(MAX_IMAGE_MB <= 4, "a 5 MB cap let 4.5–5 MB files reach Vercel's 413 before our own message");
    assert.equal(MAX_IMAGE_BYTES, MAX_IMAGE_MB * 1024 * 1024);
  });

  test("a 413 without our JSON body gets a Hebrew message with the cap; our own message wins when present", () => {
    assert.match(imageUploadErrorMessage(413), new RegExp(`${MAX_IMAGE_MB}MB`));
    assert.match(imageUploadErrorMessage(413, ""), /גדולה מדי/);
    assert.equal(imageUploadErrorMessage(400, "הקובץ אינו תמונה תקינה (JPG, PNG או WebP)"), "הקובץ אינו תמונה תקינה (JPG, PNG או WebP)");
    assert.match(imageUploadErrorMessage(401), /התחברו/);
    assert.match(imageUploadErrorMessage(500, undefined), /שגיאה/);
    assert.match(imageUploadErrorMessage(500, 42), /שגיאה/, "a non-string error field is ignored");
    assert.match(imageUploadErrorMessage(503, "Service unavailable"), /לא זמין/, "a gateway answer gets a fixed Hebrew line");
    assert.doesNotMatch(imageUploadErrorMessage(503, "Service unavailable"), /Service/);
    assert.match(imageUploadErrorMessage(502), /לא זמין/);
  });
});

describe("storage error messages", () => {
  test("too large / wrong type / auth / generic", () => {
    assert.match(storageUploadErrorMessage(413, ""), /גדול/);
    assert.match(storageUploadErrorMessage(400, '{"message":"The object exceeded the maximum allowed size"}'), /גדול/);
    assert.match(storageUploadErrorMessage(400, '{"message":"mime type video/x-matroska is not supported"}'), /פורמט/);
    assert.match(storageUploadErrorMessage(403, ""), /התחברו/);
    assert.match(storageUploadErrorMessage(500, "boom"), /שגיאה/);
  });
});

describe("timeline settings parsing", () => {
  test("defaults when missing or junk, accepts numbers and numeric strings", () => {
    assert.deepEqual(parseTimelines(null), DEFAULT_TIMELINES);
    assert.deepEqual(parseTimelines({ shipping_days: "5", filming_days: 14, review_days: "x", max_revisions: "0" }), {
      shipping_days: 5,
      filming_days: 14,
      review_days: DEFAULT_TIMELINES.review_days,
      max_revisions: 0,
    });
    assert.equal(parseTimelines({ shipping_days: -3 }).shipping_days, DEFAULT_TIMELINES.shipping_days);
    assert.equal(parseTimelines({ max_revisions: 99 }).max_revisions, DEFAULT_TIMELINES.max_revisions);
  });
});
