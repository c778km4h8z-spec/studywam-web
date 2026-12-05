/**
 * 从剪贴板事件里取出图片文件（桌面端 Ctrl/Cmd+V 粘贴上传）。
 * 只认剪贴板里的文件类条目，且 MIME 类型以 image/ 开头；不影响普通文字粘贴。
 */
export function imageFilesFromClipboard(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  for (const item of Array.from(clipboardData.items || [])) {
    if (item.kind !== "file") continue;
    if (!item.type || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}
