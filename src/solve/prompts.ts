/**
 * 做题页目录识别协议，以及旧转录标记的兼容解析。
 *
 * 图片首轮先走结构识别阶段；得到候选题目后，客户端才会发起真正的 solve。
 * 这条协议和服务端的 question_extraction phase 必须保持一致。
 *
 * 引导做题直接使用原图，旧转录标记仅用于去掉内部元数据，不替换图片依据。
 */

export { QUESTION_DISCOVERY_PROMPT as PROBLEM_TRANSCRIPT_INSTRUCTION } from "../../shared/questionDiscovery.ts";
export { parseProblemTranscript } from "../../shared/problemTranscript.ts";
