import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

/** 服务端返回给用户看的提示（联机房间，docs/MULTIPLAYER_PLAN.md 第 2 批）。 */
const zh = {
  unavailable: "联机暂时不可用，请稍后再试",
  badRequest: "房间信息不完整，请检查后再试",
  badNickname: "昵称需要 1–20 个字，不能是邮箱或电话号码",
  notFound: "没有找到这个房间，邀请码可能已失效",
  full: "房间人数已满（最多 4 人）",
  removed: "你已被房主移出这个房间",
  notHost: "只有房主可以这样做",
  tooManyRooms: "你开着的房间太多了，请先关闭一个",
  memberNotFound: "房间里没有这位成员",
  tooManyReports: "今天提交的举报太多了，请明天再试",
  codeBusy: "邀请码生成失败，请再试一次",
  imagesNotAllowed: "你的套餐暂不能在房间里发图",
  imageType: "这张图片的格式不支持，请换一张",
  imageTooLarge: "图片太大了，请换一张小一点的",
  imageNotFound: "找不到这张图片",
  imagesUnavailable: "图片暂时不能用，请稍后再试",
  roomClosed: "房间已关闭，不能再发图",
} as const;
const en: CopyShape<typeof zh> = {
  unavailable: "Playing together isn't available right now. Try again later",
  badRequest: "The room details are incomplete. Check them and try again",
  badNickname: "Nicknames need 1–20 characters and can't be an email address or phone number",
  notFound: "This room wasn't found. The invite code may no longer work",
  full: "This room is full (up to 4 people)",
  removed: "The host removed you from this room",
  notHost: "Only the host can do this",
  tooManyRooms: "You have too many open rooms. Close one first",
  memberNotFound: "This person isn't in the room",
  tooManyReports: "You've sent too many reports today. Try again tomorrow",
  codeBusy: "Couldn't create an invite code. Try again",
  imagesNotAllowed: "Your plan can't send images in rooms yet",
  imageType: "This image format isn't supported. Try another one",
  imageTooLarge: "This image is too large. Try a smaller one",
  imageNotFound: "This image wasn't found",
  imagesUnavailable: "Images aren't available right now. Try again later",
  roomClosed: "This room is closed, so no more images can be sent",
};

export const multiplayerServerText = defineCopy("server:multiplayer", { zh, en });
export const multiplayerServerCopy = serverCopy(multiplayerServerText);
