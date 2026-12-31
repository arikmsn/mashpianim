import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  IMAGE_ENCODE_LADDER,
  IMAGE_INPUT_HARD_CAP_BYTES,
  IMAGE_MAX_SIDE,
  IMAGE_MESSAGES,
  IMAGE_UPLOAD_TARGET_BYTES,
  describePreparedImage,
  fitWithin,
  imageInputProblem,
  jpegFileName,
  pngFileName,
  needsReencode,
  sizeLabel,
  sniffImageKind,
} from "../src/lib/image-prep.ts";
import { MAX_IMAGE_BYTES } from "../src/lib/uploads.ts";

const MB = 1024 * 1024;

function bytesOf(text: string, pad = 16): Uint8Array {
  const arr = new Uint8Array(Math.max(pad, text.length));
  for (let i = 0; i < text.length; i++) arr[i] = text.charCodeAt(i) & 0xff;
  return arr;
}

describe("image preparation (owner, 2026-12-31: a 413 from Vercel wiped the add-product form)", () => {
  test("the browser-side target sits well below the server cap, which sits below Vercel's 4.5 MB", () => {
    assert.ok(IMAGE_UPLOAD_TARGET_BYTES < MAX_IMAGE_BYTES);
    assert.ok(MAX_IMAGE_BYTES < 4.5 * MB);
    assert.ok(IMAGE_INPUT_HARD_CAP_BYTES > MAX_IMAGE_BYTES, "big camera files are downscaled, not refused");
  });

  test("the re-encode ladder starts at the maximum side and only steps down", () => {
    assert.equal(IMAGE_ENCODE_LADDER[0].side, IMAGE_MAX_SIDE);
    for (let i = 1; i < IMAGE_ENCODE_LADDER.length; i++) {
      const prev = IMAGE_ENCODE_LADDER[i - 1];
      const step = IMAGE_ENCODE_LADDER[i];
      assert.ok(step.side <= prev.side && step.quality <= prev.quality, `step ${i} is not smaller`);
      assert.ok(step.quality > 0.5, "never below a usable quality");
    }
  });
});

describe("sniffImageKind", () => {
  test("recognises JPEG, PNG and WebP like the server does", () => {
    assert.equal(sniffImageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), "jpeg");
    assert.equal(sniffImageKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0])), "png");
    const webp = bytesOf("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ");
    assert.equal(sniffImageKind(webp), "webp");
  });

  test("recognises iPhone HEIC by its ftyp brand, and by the name when the bytes say nothing", () => {
    assert.equal(sniffImageKind(bytesOf("\u0000\u0000\u0000\u0018ftypheic\u0000\u0000\u0000\u0000mif1heic")), "heic");
    assert.equal(sniffImageKind(bytesOf("\u0000\u0000\u0000\u0018ftypmif1\u0000\u0000\u0000\u0000mif1heic")), "heic");
    assert.equal(sniffImageKind(bytesOf("\u0000\u0000\u0000\u0018ftypisom\u0000\u0000\u0002\u0000isomiso2")), "unknown", "an MP4 is not HEIC");
    assert.equal(sniffImageKind(bytesOf("garbage-bytes-here"), "IMG_0042.HEIC"), "heic");
    assert.equal(sniffImageKind(bytesOf("garbage-bytes-here"), "IMG_0042.heif"), "heic");
  });

  test("GIF, SVG and anything else", () => {
    assert.equal(sniffImageKind(bytesOf("GIF89a\u0001\u0000\u0001\u0000")), "gif");
    assert.equal(sniffImageKind(bytesOf('<svg xmlns="http://www.w3.org/2000/svg">')), "svg");
    assert.equal(sniffImageKind(bytesOf('<?xml version="1.0"?><svg>')), "svg");
    assert.equal(sniffImageKind(bytesOf("hello, this is a text file named photo.jpg"), "photo.jpg"), "unknown");
    assert.equal(sniffImageKind(new Uint8Array(0)), "unknown");
  });
});

describe("fitWithin", () => {
  test("shrinks the longest side to the limit and keeps the aspect ratio", () => {
    assert.deepEqual(fitWithin(4000, 3000, 1600), { width: 1600, height: 1200 });
    assert.deepEqual(fitWithin(3000, 4000, 1600), { width: 1200, height: 1600 });
    assert.deepEqual(fitWithin(1600, 1600, 1600), { width: 1600, height: 1600 });
  });

  test("never scales up and never returns a zero side", () => {
    assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 });
    assert.deepEqual(fitWithin(10000, 1, 1600), { width: 1600, height: 1 });
    assert.deepEqual(fitWithin(0, 0, 1600), { width: 1, height: 1 });
  });
});

describe("needsReencode", () => {
  test("a small JPEG / PNG / WebP within the side limit is uploaded as it is", () => {
    assert.equal(needsReencode("jpeg", 0.8 * MB, 1200, 900), false);
    assert.equal(needsReencode("png", 0.2 * MB, 1600, 1600), false);
    assert.equal(needsReencode("webp", 1 * MB, 1000, 1000), false);
  });

  test("too big, too wide, or a type the server will not take → re-encode", () => {
    assert.equal(needsReencode("jpeg", IMAGE_UPLOAD_TARGET_BYTES + 1, 1200, 900), true, "over the target");
    assert.equal(needsReencode("jpeg", 0.5 * MB, 4032, 3024), true, "a phone photo's dimensions");
    assert.equal(needsReencode("heic", 0.5 * MB, 800, 600), true);
    assert.equal(needsReencode("gif", 0.1 * MB, 300, 300), true);
    assert.equal(needsReencode("unknown", 0.1 * MB, 300, 300), true);
  });
});

describe("messages and names", () => {
  test("only an absurdly large file is refused before decoding, in Hebrew with its size", () => {
    assert.equal(imageInputProblem(7 * MB), null, "a 7 MB photo is downscaled, not refused");
    assert.equal(imageInputProblem(IMAGE_INPUT_HARD_CAP_BYTES), null);
    const msg = imageInputProblem(IMAGE_INPUT_HARD_CAP_BYTES + 1);
    assert.ok(msg && msg.includes("30MB") && /גדול/.test(msg));
  });

  test("the HEIC and unreadable messages tell the user the form was kept", () => {
    assert.match(IMAGE_MESSAGES.heic, /HEIC/);
    assert.match(IMAGE_MESSAGES.heic, /נשאר/);
    assert.match(IMAGE_MESSAGES.unreadable, /JPG, PNG או WebP/);
    assert.match(IMAGE_MESSAGES.cannotShrink, /1\.5MB/);
  });

  test("describePreparedImage reports the shrink (MB from a megabyte up, KB below)", () => {
    const file = new File([new Uint8Array(10)], "x.jpg", { type: "image/jpeg" });
    assert.equal(
      describePreparedImage({ ok: true, file, originalBytes: 7.2 * MB, bytes: 0.9 * MB, width: 1600, height: 1200, reencoded: true }),
      "התמונה הוקטנה מ-7.2MB ל-922 KB ומוכנה להעלאה"
    );
    assert.equal(
      describePreparedImage({ ok: true, file, originalBytes: 1.2 * MB, bytes: 1.2 * MB, width: 800, height: 600, reencoded: false }),
      "התמונה מוכנה להעלאה (1.2MB)"
    );
    assert.equal(
      describePreparedImage({ ok: true, file, originalBytes: 20 * 1024, bytes: 20 * 1024, width: 800, height: 600, reencoded: false }),
      "התמונה מוכנה להעלאה (20 KB)",
      "small files read in KB, never 0.0MB"
    );
    assert.equal(
      describePreparedImage({ ok: true, file, originalBytes: 100 * 1024, bytes: 120 * 1024, width: 1600, height: 1200, reencoded: true }),
      "התמונה הותאמה להעלאה (120 KB)",
      "re-encoded for its size or format but not smaller: adjusted, not shrunk"
    );
    assert.equal(sizeLabel(1024 * 1024), "1.0MB");
    assert.equal(sizeLabel(512), "1 KB");
  });

  test("a re-encoded picture is named .jpg whatever it was called", () => {
    assert.equal(jpegFileName("IMG_0042.HEIC"), "IMG_0042.jpg");
    assert.equal(jpegFileName("photo.final.png"), "photo.final.jpg");
    assert.equal(jpegFileName("noext"), "noext.jpg");
    assert.equal(jpegFileName(""), "image.jpg");
    assert.equal(pngFileName("logo.PNG"), "logo.png");
    assert.equal(pngFileName("cut-out"), "cut-out.png");
  });
});
