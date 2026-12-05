import { defineCopy, serverCopy, type CopyShape } from '../i18n.ts';
const zh = {
  unavailable: '请求状态暂时无法确认，请稍后重试；本次不会绕过保护重新生成',
  completed: '此前的回答已完成。若未收到回答，请确认是否重新生成并再次消耗额度',
  running: '这条消息正在生成，请稍后重试',
  uncertain: '原请求已启动，但回答或结算状态未确认。重新生成可能再次消耗额度，需要你的确认',
  invalid: '请求编号无效，请刷新后重试',
};
const en: CopyShape<typeof zh> = {
  unavailable: 'The request status is unavailable. Please retry later; duplicate protection will remain active',
  completed: 'The previous answer is complete. If it did not arrive, confirm whether to generate again and use more credits',
  running: 'This message is being answered. Please retry later',
  uncertain: 'The original request started, but its answer or billing status is unconfirmed. Generating again may use more credits and requires your confirmation',
  invalid: 'The request ID is invalid. Please refresh and retry',
};
export const textReceiptServerText = defineCopy('server:textReceipts', { zh, en });
export const textReceiptServerCopy = serverCopy(textReceiptServerText);
