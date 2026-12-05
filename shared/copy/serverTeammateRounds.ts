import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

/** 服务端返回给用户看的提示（服务器跑整轮的队友讨论，docs/MULTIPLAYER_PLAN.md B3）。 */
const zh = {
  unavailable: "后台讨论暂时不可用，请稍后再试",
  badRequest: "这一轮讨论的内容不完整，请重新发送",
  tooLarge: "这一轮讨论的内容太多了，请先开始新的对话再继续",
  alreadyRunning: "这个对话里还有一轮讨论没有结束，请等它说完或先停止",
  tooMany: "同时进行的讨论太多了，请等其中一轮结束再发送",
  notFound: "没有找到这一轮讨论，可能已经结束并清理",
  stillRunning: "这一轮讨论还在进行，请先停止再删除",
} as const;
const en: CopyShape<typeof zh> = {
  unavailable: "Background discussions aren't available right now. Try again later",
  badRequest: "This discussion round is incomplete. Send it again",
  tooLarge: "This discussion round is too long. Start a new conversation to continue",
  alreadyRunning: "A round is still going in this conversation. Wait for it to finish or stop it first",
  tooMany: "Too many discussions are running at once. Wait for one to finish before sending",
  notFound: "This discussion round wasn't found. It may have finished and been cleared",
  stillRunning: "This discussion round is still going. Stop it before deleting it",
};

export const teammateRoundsServerText = defineCopy("server:teammateRounds", { zh, en });
export const teammateRoundsServerCopy = serverCopy(teammateRoundsServerText);
