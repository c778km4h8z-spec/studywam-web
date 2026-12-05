import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  preparing: "正在准备图片", uploading: "正在上传图片", ready: "图片已就绪", failed: "图片准备失败", retry: "重试", inline: "发送时上传",
  wait: "图片还未准备好，请等待或重试后发送", changed: "账号已切换，请重新发送", uploadFailed: "图片上传失败，请重试后发送",
} as const;
const en: CopyShape<typeof zh> = {
  preparing: "Preparing image", uploading: "Uploading image", ready: "Image ready", failed: "Image preparation failed", retry: "Retry", inline: "Uploads when sent",
  wait: "The image is not ready. Wait or retry before sending", changed: "The account changed. Please send again", uploadFailed: "Image upload failed. Retry before sending",
};
export const studyImageUploadCopy = pickCopy("studyImageUpload", { zh, en });
