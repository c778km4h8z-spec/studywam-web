import test from "node:test";
import assert from "node:assert/strict";
import { selectWrongBookImagesForPersistence } from "../src/wrongBook/wrongBookImagePersistence.ts";

test("Free/Public Beta/Plus 的错题保存入口不会产生长期图片资产", () => {
  const image = { blob: new Blob(["image"], { type: "image/jpeg" }), dataUrl: "data:image/jpeg;base64,image" };

  assert.deepEqual(selectWrongBookImagesForPersistence([image], false), []);
});

test("Pro/Max/Admin 统一走长期错题图片保存入口，并过滤无效图片", () => {
  const image = { blob: new Blob(["image"], { type: "image/jpeg" }), dataUrl: "data:image/jpeg;base64,image" };

  assert.deepEqual(selectWrongBookImagesForPersistence([image, { dataUrl: image.dataUrl }], true), [image]);
});
