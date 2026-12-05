import { defineCopy, serverCopy, type CopyShape } from '../i18n.ts';
const zh = {
  save_wrong_question:'学生明确同意保存这道题后，才把完整文字存到选定的 StudyWAM 书本与章节。先展示拟保存内容和位置；使用真实书本编号。只创建一条错题，不覆盖现有题目，不接收图片、复习评分、掌握度。重试保持相同 operationId 与全部参数。',
  create_flashcard:'学生明确同意保存这张卡片后，才把已确认的正反面文字存到选定 StudyWAM 书本与章节。不调用模型生成，不导入宿主卡组或原生卡片评分。只创建一张卡片，不接收 SM-2 或掌握度。重试保持全部参数不变。',
  record_stuck_point:'学生明确同意具体卡点文字后，为当前账号的现有错题记录这条学生确认的备注。先用 get_wrong_question 读取当前 updatedAt；只修改卡点，不能评分。删除、清除或版本冲突时停止，不自动换版本覆盖；让学生在网站处理已清除的卡点。',
  unavailable:'保存暂未确认；保留相同操作编号和全部内容，最多即时重试一次。',
  disabled:'新学习写回尚未对本账号开放。不要自动重试；原有读取和学习会话工具仍可使用。',
  conflict:'记录已变化或目标不可用。请重新读取并让学生决定；不要自动更换版本、目标或操作编号来覆盖。',
  saved:'本次操作已保存到 StudyWAM 云端；浏览器下次同步后合并。重放回执只证明该操作曾成功，不表示之后的编辑或删除被撤销。',
};
const en: CopyShape<typeof zh> = {
  save_wrong_question:'Only after the student explicitly agrees to save this problem, create its complete text in the selected StudyWAM notebook and section. First show the proposed content and destination; use real notebook IDs. Creates one wrong question, never overwrites an existing question. No images, review grades or mastery. Retry with identical operationId and all arguments.',
  create_flashcard:'Only after the student explicitly agrees to save this card, create the approved front and back text in the selected StudyWAM notebook and section. Does not call a model, import host decks or sync native-card grades. Creates one card. No SM-2 or mastery fields. Preserve every argument on retry.',
  record_stuck_point:'Only after the student explicitly agrees to the specific note, record that student-approved stuck point on an existing wrong question owned by this account. First read current updatedAt with get_wrong_question. Changes only the note, never review grades. Stop on deletion, cleared notes or version conflict; do not auto-update the version to overwrite. Cleared notes must be handled by the student on the website.',
  unavailable:'Saving is unconfirmed. Keep the same operation ID and all content; retry immediately at most once.',
  disabled:'New learning writes are not open for this account. Do not retry automatically; existing read and learning-session tools remain available.',
  conflict:'The record changed or the destination is unavailable. Read again and let the student decide; do not automatically change the version, destination or operation ID to overwrite.',
  saved:'This operation was saved to StudyWAM cloud and merges at the browser’s next sync. A replayed receipt proves the operation previously succeeded; it does not undo later edits or deletions.',
};
export const mcpLearningWriteText=defineCopy('server:mcpLearningWrites',{zh,en});
export const mcpLearningWriteCopy=serverCopy(mcpLearningWriteText);
