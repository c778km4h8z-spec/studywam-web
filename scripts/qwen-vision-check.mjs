// 独立的对比测试脚本，不接入 App，也不改动 StudyWAM 任何代码。
// 用法：
//   1. 把下面 IMAGE_PATH 改成你电脑上一张真实作业照片的路径。
//   2. 在终端里设置环境变量后再跑（不要把 key 直接写进这个文件、更不要贴到聊天里）：
//        export QWEN_API_KEY="你的key"
//        node scripts/qwen-vision-check.mjs
//
// 这个脚本假设你的 key 是国内千问AI平台（platform.qianwenai.com）签发的，
// 用的是它的 OpenAI 兼容模式接口（不是国际站 qwen.ai/apiplatform，两者 base_url 不同）。
// 如果第一次跑报 401/403，大概率是 base_url 或者 key 类型不对，把报错原文发我，
// 我再调整 BASE_URL。

import { readFileSync } from "node:fs";
import { extname } from "node:path";

const IMAGE_PATH = "~/Desktop/homework-page.jpg"; // ← 改成你的真实图片路径

const BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
// 查找错题的输入永远带图，必须用支持视觉输入的 VL 系列模型，跟 shared/qwen.ts 的默认值保持一致。
const MODEL = process.env.QWEN_MODEL || "qwen3.8-flash";
const API_KEY = process.env.QWEN_API_KEY;

function mediaTypeFor(path) {
  const ext = extname(path).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

function toBase64DataUrl(path) {
  const bytes = readFileSync(path);
  const mediaType = mediaTypeFor(path);
  return `data:${mediaType};base64,${bytes.toString("base64")}`;
}

export async function main() {
  if (!API_KEY) {
    console.error("请先在终端里 export QWEN_API_KEY=你的key，再运行这个脚本。");
    process.exitCode = 1;
    return;
  }
  const dataUrl = toBase64DataUrl(IMAGE_PATH);
  console.log(`图片大小：${(dataUrl.length / 1024).toFixed(0)} KB（base64 后）`);

  const body = {
    model: MODEL,
    messages: [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: dataUrl } },
          {
            type: "text",
            text: "请检查下面这些题目和我的作答，找出做错的题，按题号列出问题。",
          },
        ],
      },
    ],
    // 跟生产的 batch_check 参数保持一致：为逐题核对留出思考空间，同时把
    // 同步 Function 的最长响应控制在可验收范围内。
    enable_thinking: true,
    thinking_budget: 6144,
    max_completion_tokens: 16384,
  };

  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(BASE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.error("请求本身失败（网络问题）：", error.message);
    process.exit(1);
  }
  const elapsedMs = Date.now() - startedAt;

  const text = await response.text();
  console.log(`\n耗时：${elapsedMs}ms`);
  console.log(`HTTP 状态：${response.status}`);

  if (!response.ok) {
    console.log("\n请求失败，原始响应（把这段发给 Claude 帮忙判断是不是 base_url/key 类型不对）：");
    console.log(text);
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    console.log("\n响应不是合法 JSON，原始内容：");
    console.log(text);
    process.exit(1);
  }

  console.log("\n=== usage ===");
  console.log(JSON.stringify(data.usage, null, 2));

  console.log("\n=== finish_reason ===");
  console.log(data.choices?.[0]?.finish_reason);

  console.log("\n=== 模型回复内容 ===");
  console.log(data.choices?.[0]?.message?.content);
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectExecution) main();
