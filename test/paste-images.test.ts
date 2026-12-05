import test from "node:test";
import assert from "node:assert/strict";
import { imageFilesFromClipboard } from "../src/images/pasteImages.ts";

function fakeClipboardItem(kind: string, type: string, file: File | null) {
  return { kind, type, getAsFile: () => file };
}

test("剪贴板里的图片文件条目被取出", () => {
  const file = new File(["fake"], "clipboard.png", { type: "image/png" });
  const clipboardData = {
    items: [fakeClipboardItem("file", "image/png", file)],
  } as unknown as DataTransfer;

  const files = imageFilesFromClipboard(clipboardData);
  assert.equal(files.length, 1);
  assert.equal(files[0], file);
});

test("普通文字粘贴（string 条目）不产生任何文件", () => {
  const clipboardData = {
    items: [fakeClipboardItem("string", "text/plain", null)],
  } as unknown as DataTransfer;

  assert.deepEqual(imageFilesFromClipboard(clipboardData), []);
});

test("非图片类型的文件条目（比如粘贴一个 .txt 文件）被忽略", () => {
  const file = new File(["fake"], "notes.txt", { type: "text/plain" });
  const clipboardData = {
    items: [fakeClipboardItem("file", "text/plain", file)],
  } as unknown as DataTransfer;

  assert.deepEqual(imageFilesFromClipboard(clipboardData), []);
});

test("clipboardData 为空时不抛错，返回空数组", () => {
  assert.deepEqual(imageFilesFromClipboard(null), []);
  assert.deepEqual(imageFilesFromClipboard(undefined), []);
});

test("多个图片条目全部取出，保持顺序", () => {
  const fileA = new File(["a"], "a.png", { type: "image/png" });
  const fileB = new File(["b"], "b.jpg", { type: "image/jpeg" });
  const clipboardData = {
    items: [
      fakeClipboardItem("file", "image/png", fileA),
      fakeClipboardItem("string", "text/plain", null),
      fakeClipboardItem("file", "image/jpeg", fileB),
    ],
  } as unknown as DataTransfer;

  assert.deepEqual(imageFilesFromClipboard(clipboardData), [fileA, fileB]);
});
