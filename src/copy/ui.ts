import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 共用界面组件（图片查看、重命名、分页、搜索框等）的文案。 */
const zh = {
  image: "图片",
  imageDialog: (label: string) => `${label}大图`,
  closePreview: "关闭图片预览",
  close: "关闭",
  collapseImage: "点击收起图片",
  enlarge: (label: string) => `放大查看${label}`,
  viewLarge: "点击查看大图",
  nameEmpty: "名称不能为空",
  nameSaveFailed: "名称保存失败，请稍后重试",
  saveName: "保存名称",
  cancelRename: "取消重命名",
  cancel: "取消",
  renameLabel: (label: string) => `${label}，重命名`,
  rename: "重命名",
  pagination: (label: string) => `${label}分页`,
  previousPage: "上一页",
  nextPage: "下一页",
  pageBefore: "第",
  pageAfter: (count: number) => `/ ${count} 页`,
  pageInput: (label: string, count: number) => `${label}：跳到第几页，共 ${count} 页`,
  jumpToLatest: "回到最新内容",
  questionImages: "题目图片",
  clear: (label: string) => `清除${label}`,
  clearSearch: "清除搜索",
} as const;

const en: CopyShape<typeof zh> = {
  image: "Image",
  imageDialog: (label) => `${label}, full size`,
  closePreview: "Close image preview",
  close: "Close",
  collapseImage: "Tap to close the image",
  enlarge: (label) => `View ${label} larger`,
  viewLarge: "Tap to view full size",
  nameEmpty: "The name can't be empty",
  nameSaveFailed: "Couldn't save the name. Please try again later",
  saveName: "Save name",
  cancelRename: "Cancel rename",
  cancel: "Cancel",
  renameLabel: (label) => `${label}, rename`,
  rename: "Rename",
  pagination: (label) => `${label} pages`,
  previousPage: "Previous",
  nextPage: "Next",
  pageBefore: "Page",
  pageAfter: (count) => `/ ${count}`,
  pageInput: (label, count) => `${label}: go to page (${count} total)`,
  jumpToLatest: "Back to latest",
  questionImages: "Question images",
  clear: (label) => `Clear ${label}`,
  clearSearch: "Clear search",
};

export const uiCopy = pickCopy("ui", { zh, en });
