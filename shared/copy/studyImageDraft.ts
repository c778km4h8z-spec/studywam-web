import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";
const zh = {
  invalid: "图片上传信息无效，请重新选择图片",
  unavailable: "图片上传未确认，请重试",
  locked: "当前账号不能上传图片",
  expired: "图片上传已过期，请重新上传后发送",
  tooLarge: "图片内容太多，请减少图片后重试",
} as const;
const en: CopyShape<typeof zh> = {
  invalid: "Invalid image upload. Please select the image again",
  unavailable: "Image upload could not be confirmed. Please retry",
  locked: "This account cannot upload images",
  expired: "The image upload has expired. Upload it again before sending",
  tooLarge: "Too much image content. Remove some images and retry",
};
export const studyImageDraftCopy = serverCopy(defineCopy("server:studyImageDraft", { zh, en }));
