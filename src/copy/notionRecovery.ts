import { pickCopy } from '../i18n/copy.ts';
import type { CopyShape } from '../../shared/i18n.ts';

const zh = {
  title: '恢复上次导出',
  description: '上次导出可能已在 Notion 建好页面。先在 Notion 搜索“StudyWAM 学习进度”，找到后把页面链接贴在下面。后续导出会替换所选页面正文，请选择上次的 StudyWAM 导出页。',
  page: '已有导出页的链接或编号',
  usePage: '继续使用这个页面',
  missing: '我已检查 Notion，确认上次没有创建导出页',
  reset: '确认后重新准备导出',
  busy: '正在恢复…',
  failed: '恢复失败，请检查页面链接后重试',
} as const;
const en: CopyShape<typeof zh> = {
  title: 'Recover the last export',
  description: 'The last export may already have created a Notion page. Search Notion for “StudyWAM Progress”, then paste that page’s link below. Future exports will replace the selected page’s contents; choose the previous StudyWAM export page.',
  page: 'Existing export page link or ID',
  usePage: 'Keep using this page',
  missing: 'I checked Notion and confirmed that the last export created no page',
  reset: 'Confirm and prepare to export again',
  busy: 'Recovering…',
  failed: 'Recovery failed. Check the page link and try again',
};
export const notionRecoveryCopy = pickCopy('notionRecovery', { zh, en });
