// StudyWAM 的新生产请求统一使用同一个原生多模态模型。
// 旧任务已经持久化的 provider_model 仍按其原值恢复和结算，不经过这里改写。
// DeepSeek 文档中的产品版本名是 DeepSeek-V4.1-Flash，API 请求 ID 是 deepseek-flash。
export const DEEPSEEK_V41_FLASH_MODEL = "deepseek-flash";

/**
 * DeepSeek 官方文档（api-docs.deepseek.com/quick_start/pricing）明确写着
 * deepseek-flash（DeepSeek-V4.1-Flash）的 context length 是 1M、最大输出是
 * 384K，且输入+输出共享同一个 context window（不是两个独立的额度）。精确的
 * 整数值取自模型 metadata：1M = 1,048,576，384K = 393,216（384 * 1024）。
 *
 * 这两个常量只服务"这段内容能不能一次性发给模型"这一类判断（讲题检查的
 * Context Planner 等），跟 shared/tokenBilling.ts 里"这次要预扣多少额度"的
 * 计费估算是两件不同的事，不应该共用同一个数字：
 *   - 计费估算故意往高估，避免真实结算超过预扣（宁可多预扣，不能少预扣）；
 *   - 这里的容量常量要尽量贴近真实值，估得太保守会让本来能一次发完的内容被
 *     错误地切成好几段，白白多花请求次数和等待时间（这正是上一版
 *     128K/32K 保守值犯的错误：当时没有查到官方定价页，只按第三方一份
 *     不完全适用的报告估了一个偏小的数字）。
 *
 * 任何需要"这个模型单次能装多少 token"的代码都必须从这里读常量，不能在各自
 * 的业务模块里各写一个数字。
 */
export const DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS = 1_048_576;
export const DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS = 393_216;

/** Token 估算是启发式，不是真实分词器；规划时额外预留的安全边际。 */
export const DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS = 4_000;

/**
 * 官方视觉文档：每张图片经过缩放后固定按至多 1024 token 计入上下文，与图片
 * 原始分辨率、字节大小无关。这是"这张图占多少上下文容量"的事实常量，跟
 * shared/tokenBilling.ts 里 DEEPSEEK_IMAGE_TOKEN_RESERVE_PER_IMAGE（计费预扣、
 * 故意估得更高）是两个不同用途的数字，不要合并成一个。
 */
export const DEEPSEEK_IMAGE_CONTEXT_TOKENS = 1_024;
