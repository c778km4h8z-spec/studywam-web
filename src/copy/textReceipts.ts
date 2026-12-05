import type { CopyShape } from '../../shared/i18n.ts';
import { pickCopy } from '../i18n/copy.ts';
const zh = {
  completed: '此前的回答已经完成，但可能未送达。重新生成会再次消耗额度。要重新生成吗？',
  uncertain: '原请求已启动，回答或结算状态尚未确认。重新生成可能再次消耗额度。要继续吗？',
  storageFailed: '无法保存新的请求编号，请允许本机存储后重试；尚未重新生成',
};
const en: CopyShape<typeof zh> = {
  completed: 'The previous answer is complete, but may not have arrived. Generating again will use more credits. Generate again?',
  uncertain: 'The original request started, but its answer or billing status is unconfirmed. Generating again may use more credits. Continue?',
  storageFailed: 'The new request ID could not be saved. Please allow local storage and retry; regeneration has not started',
};
export const textReceiptsCopy = pickCopy('textReceipts', { zh, en });
