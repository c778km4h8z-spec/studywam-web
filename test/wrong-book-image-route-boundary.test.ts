import { readAppFile, readAppHostSources } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { syncWrongBookCloudImages } from "../src/cloudWrongBookImages.ts";

const read = (relative: string) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function memoryStorage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  } as unknown as Storage & { values: Map<string, string> };
}

const MANIFEST_PREFIX = "studywam-wrong-book-cloud-images-v1:";

test("离开再回到 /wrong-book 不会重复上传已经同步过的图片", async () => {
  const storage = memoryStorage({
    [`${MANIFEST_PREFIX}owner-a`]: JSON.stringify({ "entry-a:image-a": "1234:2026-09-01" }),
  });
  let requests = 0;
  const localImage = {
    id: "image-a",
    blob: new Blob(["jpeg"], { type: "image/jpeg" }),
    size: 1234,
    createdAt: "2026-09-01",
  };

  const runOnce = () => syncWrongBookCloudImages({
    userId: "owner-a",
    entries: [{ id: "entry-a", imageIds: ["image-a"] }],
    getImage: async () => localImage,
    saveImage: async () => {},
    options: {
      accessToken: "token-a",
      fetchImpl: async () => {
        requests += 1;
        throw new Error("已经同步过的图片不该再发请求");
      },
    },
    storage,
  });

  // 第一次进入页面。
  const first = await runOnce();
  // 去 /cards 再回来，controller 重新跑一轮。
  const second = await runOnce();

  assert.deepEqual(first, { uploaded: 0, downloaded: 0, restoredEntryIds: [] });
  assert.deepEqual(second, { uploaded: 0, downloaded: 0, restoredEntryIds: [] });
  assert.equal(requests, 0, "指纹没变就不该重传，否则每次切页面都会重复上传");
});

test("manifest 按账号分区：另一个账号的同步读不到、也写不脏上一个账号的记录", async () => {
  const storage = memoryStorage({
    [`${MANIFEST_PREFIX}owner-a`]: JSON.stringify({ "entry-a:image-a": "1234:2026-09-01" }),
  });

  const result = await syncWrongBookCloudImages({
    userId: "owner-b",
    // B 自己的错题本里这条没有图片，所以这一轮什么都不用传。
    entries: [{ id: "entry-b", imageIds: [] }],
    getImage: async () => null,
    saveImage: async () => {
      throw new Error("不该把 A 的图片写进 B");
    },
    options: {
      accessToken: "token-b",
      fetchImpl: async () => {
        throw new Error("不该替 B 去取 A 的图片");
      },
    },
    storage,
  });

  assert.deepEqual(result, { uploaded: 0, downloaded: 0, restoredEntryIds: [] });
  assert.equal(
    storage.values.get(`${MANIFEST_PREFIX}owner-a`),
    JSON.stringify({ "entry-a:image-a": "1234:2026-09-01" }),
    "A 的 manifest 必须原样保留",
  );
  assert.equal(storage.values.get(`${MANIFEST_PREFIX}owner-b`), "{}");
});

test("错题图片云同步归 account runtime，不随 route 挂载/卸载重启", async () => {
  const [providers, cloudController, appRouter, wrongBookRoute, wrongBookPage, practiceGenerator, app] =
    await Promise.all([
      read("../src/app/AccountRuntimeProviders.tsx"),
      read("../src/cloud/useCloudSyncController.tsx"),
      read("../src/app/AppRouter.tsx"),
      read("../src/wrongBook/WrongBookRoute.tsx"),
      read("../src/wrongBook/WrongBookPage.tsx"),
      read("../src/wrongBook/PracticeGenerator.tsx"),
      readAppHostSources(),
    ]);

  // 唯一的挂载点在 account runtime 那一层，它在 AppRouter 外面。
  assert.match(providers, /useWrongBookImageSyncController\(\{/);
  for (const [name, source] of [
    ["AppRouter", appRouter],
    ["WrongBookRoute", wrongBookRoute],
    ["WrongBookPage", wrongBookPage],
    ["PracticeGenerator", practiceGenerator],
    ["App", app],
  ] as const) {
    assert.doesNotMatch(
      code(source),
      /useWrongBookImageSyncController/,
      `${name} 不该自己启动错题图片云同步 controller`,
    );
  }

  // 上传/删除都不由页面直接发起：页面只拿到一个读本地图片的函数。
  for (const [name, source] of [
    ["WrongBookRoute", wrongBookRoute],
    ["WrongBookPage", wrongBookPage],
  ] as const) {
    assert.doesNotMatch(code(source), /cloudWrongBookImages|syncWrongBookCloudImages|saveWrongBookImage/, `${name} 不该直接碰云端图片`);
    assert.doesNotMatch(code(source), /addEventListener\(\s*"online"/, `${name} 不该自己注册 online 监听`);
  }
  assert.match(wrongBookPage, /loadWrongBookImage/);

  // online 重试监听只在 cloud controller 里注册一次，并按账号维度重建。
  assert.equal((cloudController.match(/addEventListener\("online"/g) || []).length, 1);
  assert.equal((cloudController.match(/removeEventListener\("online"/g) || []).length, 1);
  assert.match(cloudController, /\}, \[accessToken, getSession, onAuthFailure, userId\]\);/);
});

test("account runtime 包在 Router 外层，route 变化不会重建它", async () => {
  const main = await read("../src/main.tsx");
  assert.ok(
    main.indexOf("<AccountRuntimeProviders") < main.indexOf("<AppRouter"),
    "AccountRuntimeProviders 必须在 AppRouter 外层，否则换页会重建 account runtime",
  );
  assert.match(main, /<AccountRuntimeProviders key=\{session\.user\.id\}>/);
});
