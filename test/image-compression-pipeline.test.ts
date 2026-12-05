import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fitWithinMaxDimension, WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION, MAX_IMAGE_DIMENSION, TARGET_COMPRESSED_IMAGE_BYTES, readImageAsCompressedBase64, readImagesAsCompressedBase64 } from "../src/images/imageCompression.ts";

/** Real compression control flow with deterministic browser codec doubles. */
function codec(t: TestContext, sizes: number[] = [100]) {
  const files = new Map<string, File>();
  const revoked: string[] = [];
  const widths: number[] = [];
  const reads: Blob[] = [];
  let active = 0;
  let peak = 0;
  let count = 0;
  t.mock.method(URL, "createObjectURL", (file: File) => {
    const url = `blob:test-${files.size}`;
    files.set(url, file);
    return url;
  });
  t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
  class TestImage {
    width = 8000;
    height = 6000;
    name = "";
    onload = () => {};
    onerror = () => {};
    set src(url: string) {
      const file = files.get(url)!;
      this.name = file.name;
      active++;
      peak = Math.max(peak, active);
      setTimeout(() => {
        active--;
        if (file.name === "broken") this.onerror();
        else this.onload();
      }, file.name === "first" ? 10 : 0);
    }
  }
  class TestReader {
    result = "";
    onload = () => {};
    readAsDataURL(blob: Blob) {
      reads.push(blob);
      void blob.text().then((text) => {
        this.result = `data:image/jpeg;base64,${text}`;
        this.onload();
      });
    }
  }
  const globals: Record<string, unknown> = {
    Image: TestImage,
    FileReader: TestReader,
    document: {
      createElement: () => {
        let name = "";
        return {
          width: 0, height: 0,
          getContext: () => ({ drawImage: (image: TestImage) => { name = image.name; } }),
          toBlob(this: { width: number }, callback: (blob: Blob) => void) {
            widths.push(this.width);
            const size = sizes[Math.min(count++, sizes.length - 1)];
            callback(new Blob([name.padEnd(size, " ")], { type: "image/jpeg" }));
          },
        };
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { files, revoked, widths, reads, peak: () => peak };
}

test("大照片超标重试只能继续缩小；原图不先转base64", async (t) => {
  const browser = codec(t, [TARGET_COMPRESSED_IMAGE_BYTES + 100, 100]);
  const file = new File(["camera"], "first", { type: "image/jpeg" });
  const result = await readImageAsCompressedBase64(file);
  assert.equal(browser.widths.length, 2);
  assert.ok(browser.widths.every((width) => width <= MAX_IMAGE_DIMENSION));
  assert.ok(browser.widths[1] < browser.widths[0]);
  assert.deepEqual(browser.reads, [result.blob]);
  assert.equal(browser.revoked.length, 1);
});

test("无法压到安全体积必须失败，不能上传超标结果", async (t) => {
  const browser = codec(t, [TARGET_COMPRESSED_IMAGE_BYTES + 1]);
  await assert.rejects(readImageAsCompressedBase64(new File(["x"], "large", { type: "image/jpeg" })), /仍然过大/);
  assert.equal(browser.widths.length, 7);
  assert.equal(browser.reads.length, 0);
});

test("多图最多同时解码两张，乱序完成仍保留原顺序，单图失败不丢其他图", async (t) => {
  const browser = codec(t);
  const files = ["first", "second", "broken", "fourth"].map((name) => new File(["x"], name, { type: "image/jpeg" }));
  const result = await readImagesAsCompressedBase64(files);
  assert.equal(browser.peak(), 2);
  assert.deepEqual(result.images.map((image) => image.base64.trim()), ["first", "second", "fourth"]);
  assert.deepEqual(result.errors, ["图片解析失败"]);
  assert.equal(browser.revoked.length, 4, "失败图片也释放object URL");
});

test("错题云端副本的最长边统一限制为 720 px，且小图不会放大", () => {
  assert.deepEqual(fitWithinMaxDimension(1440, 1080, WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION), {
    width: 720,
    height: 540,
  });
  assert.deepEqual(fitWithinMaxDimension(900, 1600, WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION), {
    width: 405,
    height: 720,
  });
  assert.deepEqual(fitWithinMaxDimension(320, 240, WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION), {
    width: 320,
    height: 240,
  });
});
