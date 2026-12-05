import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 添加到主屏幕与版本更新提示的界面文案。 */
const zh = {
  iosSteps: "iOS 添加到主屏幕步骤",
  androidSteps: "Android 安装步骤",
  iosBrowser: "iOS 浏览器",
  androidBrowser: "Android 浏览器",
  addToHome: "添加到主屏幕",
  install: "安装 StudyWAM",
  closeGuide: "关闭安装说明",
  iosSafariShare: "点底部的分享按钮；如果工具栏在顶部，就点顶部的分享按钮",
  iosOtherShare: "点当前浏览器工具栏里的分享按钮",
  iosFind: "向下滑，找到「添加到主屏幕」",
  iosAdd: "点「添加」",
  androidMenu: "点右上角三个点",
  androidChoose: "选「添加到主屏幕」或「安装应用」",
  androidConfirm: "确认",
  bannerMessage: "添加到主屏幕，像 app 一样打开",
  opening: "正在打开…",
  howTo: "看怎么做",
  closeBanner: "关闭添加到主屏幕提示",
  updateAvailable: "有新版本，点击刷新",
  refreshing: "刷新中…",
  refresh: "刷新",
  closeUpdate: "关闭更新提示",
} as const;

const en: CopyShape<typeof zh> = {
  iosSteps: "Steps to add to Home Screen on iOS",
  androidSteps: "Steps to install on Android",
  iosBrowser: "iOS browser",
  androidBrowser: "Android browser",
  addToHome: "Add to Home Screen",
  install: "Install StudyWAM",
  closeGuide: "Close install steps",
  iosSafariShare: "Tap the Share button at the bottom (or at the top if your toolbar is there)",
  iosOtherShare: "Tap the Share button in your browser's toolbar",
  iosFind: "Scroll down to \"Add to Home Screen\"",
  iosAdd: "Tap \"Add\"",
  androidMenu: "Tap the three dots in the top right",
  androidChoose: "Choose \"Add to Home screen\" or \"Install app\"",
  androidConfirm: "Confirm",
  bannerMessage: "Add to your Home Screen to open it like an app",
  opening: "Opening…",
  howTo: "Show me how",
  closeBanner: "Dismiss Add to Home Screen tip",
  updateAvailable: "A new version is ready. Tap to refresh",
  refreshing: "Refreshing…",
  refresh: "Refresh",
  closeUpdate: "Dismiss update notice",
};

export const pwaCopy = pickCopy("pwa", { zh, en });
