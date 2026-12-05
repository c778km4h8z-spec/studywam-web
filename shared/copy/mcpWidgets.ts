import { defineCopy, serverCopy, type CopyShape } from '../i18n.ts';

const zh = {
  titles: { show_review_card: '在对话里复习一张卡片', show_solution_nodes: '查看解题步骤', prepare_review_grade: '准备你的复习选择', grade_review_card: '保存你的复习选择' },
  descriptions: {
    show_review_card: '读取当前账号已同步的一张卡片，先回忆再揭晓。在兼容 MCP Apps 的宿主里显示界面。只读，不创建卡片或修改复习。模型不能代填评分；原生卡片评分不会自动同步。',
    show_solution_nodes: '只读当前账号已保存会话的解题节点；没有可靠证据时显示待答，不将节点判断当成 SM-2 掌握度。按页读取，不读取图片或其他会话。',
    prepare_review_grade: '仅供组件在学生点击会或不会之后调用，模型不得调用或代填。绑定当前卡片版本与选择并生成短期凭证，不更新学习状态。客户端标记不证明真人点击。权限、默认关闭的门禁与账号归属由服务端校验。',
    grade_review_card: '仅供组件提交学生点击产生的固定选择。模型不得调用、伪造点击标记或获取凭证。服务端验证账号、OAuth 客户端、门禁、一次性凭证和卡片版本，再由现有 SM-2 计算复习字段。重试保持全部参数；失败时不可自动换版本、选择或编号。',
  },
  disabled: '对话里的复习界面尚未开放，请继续使用现有复习入口。',
  readOnly: '可以回忆和揭晓；本账号暂未开放评分写回。',
  cloudOnly: '只显示已同步到 StudyWAM 云端的记录；浏览器尚未同步的修改可能不可见。',
  saved: '你的选择已保存到 StudyWAM 云端，浏览器下次同步后合并。回执重放不会撤销之后的修改或删除。',
  unavailable: '本次评分尚未确认。请保留同一操作重试；记录变化时重新打开卡片再决定。',
  notFound: '这张卡片尚未同步或已经删除，请在 StudyWAM 中查看。',
  invalidCard: '这张卡片缺少可用的文字或复习数据，请在 StudyWAM 中检查。',
};
const en: CopyShape<typeof zh> = {
  titles: { show_review_card: 'Review a card in this conversation', show_solution_nodes: 'View solution steps', prepare_review_grade: 'Prepare your review choice', grade_review_card: 'Save your review choice' },
  descriptions: {
    show_review_card: 'Read one cloud-synced card owned by this account, recall before revealing it, and render UI in an MCP Apps host. Read-only; never creates a card or changes review state. The model must not grade. Native host flashcard grades are not automatically synced.',
    show_solution_nodes: 'Read saved solution nodes from one conversation owned by this account. Missing reliable evidence stays open. Node judgments are not SM-2 mastery. Read one page, no images or unrelated conversations.',
    prepare_review_grade: 'App-only. Call only after the student clicks know or again in the component. The model must not call or fill it. Binds the current card version and choice to a short-lived capability; does not update learning state. A client marker is not proof of a human click. Server authorization, closed-by-default gates and ownership remain mandatory.',
    grade_review_card: 'App-only. Submit the fixed choice made by a student click. The model must not call, forge a click marker or obtain a capability. The server checks identity, OAuth client, gates, one-use capability and card version before calculating the existing SM-2 fields. Preserve every argument on retry. Never automatically change the version, choice or operation ID after failure.',
  },
  disabled: 'In-conversation review UI is not open yet. Continue using the existing review entry.',
  readOnly: 'Recall and reveal are available; review writes are not open for this account.',
  cloudOnly: 'Only cloud-synced StudyWAM records are shown. Unsynced browser edits may not be visible.',
  saved: 'Your choice was saved to StudyWAM cloud and merges at the browser’s next sync. Receipt replay never undoes later edits or deletion.',
  unavailable: 'This review is unconfirmed. Retry the same operation; if the record changed, reopen the card and decide again.',
  notFound: 'This card has not synced or was deleted. Check it in StudyWAM.',
  invalidCard: 'This card is missing usable text or review data. Check it in StudyWAM.',
};
export const mcpWidgetText = defineCopy('server:mcpWidgets', { zh, en });
export const mcpWidgetCopy = serverCopy(mcpWidgetText);
