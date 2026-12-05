import test from "node:test";
import assert from "node:assert/strict";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";

function assertMetadataOnly(record) {
  assert.equal(record.hadImage, true);
  assert.ok(record.imageCount > 0);
  assert.equal(record.imageIds, undefined);
  assert.doesNotMatch(JSON.stringify(record), /data:image|base64|blob/i);
}

test("chat、solve 首轮、solve 追问和 explain 的 History 只保存图片 metadata", () => {
  const cases = [
    {
      name: "chat",
      messages: [
        { role: "user", displayText: "看看这张图", imageDataUrls: ["data:image/png;base64,chat"] },
        { role: "assistant", displayText: "我看到了题目的结构。", imageDataUrls: [] },
      ],
    },
    {
      name: "solve first round",
      messages: [
        { role: "user", displayText: "题目如图", imageDataUrls: ["data:image/jpeg;base64,solve"] },
        { role: "assistant", displayText: "先找已知量。", imageDataUrls: [] },
      ],
    },
    {
      name: "solve follow-up",
      messages: [
        { role: "user", displayText: "题目如图", imageDataUrls: ["data:image/jpeg;base64,first"] },
        { role: "assistant", displayText: "先看条件。", imageDataUrls: [] },
        { role: "user", displayText: "补充图片", imageDataUrls: ["data:image/jpeg;base64,follow-up"] },
      ],
    },
    {
      name: "explain",
      messages: [
        { role: "user", displayText: "题目和我的思路", imageDataUrls: ["data:image/webp;base64,explain"] },
        { role: "assistant", displayText: "你的思路漏了一个条件。", imageDataUrls: [] },
      ],
    },
  ];

  for (const item of cases) {
    const records = buildHistoryMessageRecords(item.messages);
    assert.equal(records.length, item.messages.length, item.name);
    assertMetadataOnly(records[0]);
    assert.equal(records[0].displayText, item.messages[0].displayText, item.name);
    assert.equal(records[1].displayText, item.messages[1].displayText, item.name);
    assert.equal(records[1].hadImage, false, item.name);
    assert.equal(records[1].imageCount, undefined, item.name);
  }
});

test("旧 History 的 imageIds 继续保留引用，但不生成新的原图字段", () => {
  const records = buildHistoryMessageRecords([
    {
      role: "user",
      displayText: "旧版图片题",
      hadImage: true,
      imageIds: ["history-img-legacy-0-0", "history-img-legacy-0-0"],
    },
  ]);

  assert.deepEqual(records[0].imageIds, ["history-img-legacy-0-0"]);
  assert.equal(records[0].imageCount, 1);
  assert.doesNotMatch(JSON.stringify(records[0]), /data:image|base64|blob/i);
});

test("旧 History 缺失图片时降级为文字，继续打开不会抛错", async () => {
  const restored = await restoreHistoryMessages(
    {
      messages: [
        {
          role: "user",
          displayText: "旧版题目文字",
          imageIds: ["history-img-missing"],
        },
        { role: "assistant", displayText: "可以继续从文字开始。", imageIds: [] },
      ],
    },
    {
      getImage: async () => null,
      readImage: async () => {
        throw new Error("不应读取缺失图片");
      },
    },
  );

  assert.equal(restored[0].displayText, "旧版题目文字");
  assert.deepEqual(restored[0].imageDataUrls, []);
  assert.equal(restored[0].apiContent, "旧版题目文字");
  assert.equal(restored[1].displayText, "可以继续从文字开始。");
});

test("缺少历史图片引用的旧记录仍可用关联错题本图片兜底", async () => {
  const restored = await restoreHistoryMessages(
    {
      messages: [
        { role: "user", displayText: "（题目图片）" },
        { role: "assistant", displayText: "先找出已知量。", imageIds: [] },
      ],
    },
    {
      fallbackImageIds: ["wrong-book-image-1"],
      getImage: async (id) => ({ id, blob: new Blob(["image"], { type: "image/jpeg" }) }),
      readImage: async () => ({
        dataUrl: "data:image/jpeg;base64,restored",
        mediaType: "image/jpeg",
        base64: "restored",
      }),
    },
  );

  assert.deepEqual(restored[0].imageDataUrls, ["data:image/jpeg;base64,restored"]);
  assert.equal(restored[0].apiContent[0].type, "image");
  assert.equal(restored[0].apiContent.at(-1).text, "（题目图片）");
  assert.deepEqual(restored[1].imageDataUrls, []);
});
