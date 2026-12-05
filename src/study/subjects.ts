import { CARD_SUBJECTS } from "../../shared/cardGeneration.ts";

/** 错因「思路没想到」：讲题里记下漏掉的关键点时自动使用。 */
export const MISSED_APPROACH_REASON = "思路没想到";
export const CATEGORIES = ["审题错误", "公式记错", "计算错了", MISSED_APPROACH_REASON, "其他"];
export const UNCLASSIFIED_TOPIC = "未分类";
export const UNFILLED_REASON = "未填写";
/** 错因与章节里的「其他」：存储值，选中后可以另填细分说明。 */
export const OTHER_TERM = "其他";
/** 「全部」学科视图：也会作为学习卡片的学科值写入，属于存储值。 */
export const ALL_TERM = "全部";
/** 从多个章节的错题一起生成卡片时，卡片的章节值。 */
export const MIXED_REVIEW_CHAPTER = "综合复习";
export const BASE_CHAPTERS = ["一元二次方程", "二次函数", "圆", "相似", "锐角三角函数", "概率与统计", "旋转与对称", "投影与视图"];
export const CHEM_CHAPTERS = ["物质的构成（分子原子离子）", "元素与化学式", "质量守恒与化学方程式", "溶液与溶质质量分数", "酸和碱", "盐与化肥", "金属与金属材料", "燃烧与燃料", "化学实验基本操作", "化学计算"];
export const PHYS_CHAPTERS = ["力与运动", "压强与浮力", "简单机械与功", "内能与热机", "电流电路与欧姆定律", "电功率与安全用电", "电与磁", "光的反射与折射", "声现象", "能源与可持续发展"];
export const BIO_CHAPTERS = ["细胞的结构与功能", "生物的营养（消化与吸收）", "呼吸作用与呼吸系统", "循环系统与血液", "神经调节与激素调节", "生殖与发育", "遗传与变异", "生态系统与环境", "动植物的分类与多样性", "健康与传染病"];

// 科目配置：以后再加新科目，只需要在这里新增一项，其余逻辑都通用
export const SUBJECTS: Record<string, { label: string; baseChapters: string[] }> = {
  general: { label: "其他", baseChapters: [] },
  math: {
    label: "数学",
    baseChapters: BASE_CHAPTERS,
  },
  chemistry: {
    label: "化学",
    baseChapters: CHEM_CHAPTERS,
  },
  physics: {
    label: "物理",
    baseChapters: PHYS_CHAPTERS,
  },
  biology: {
    label: "生物",
    baseChapters: BIO_CHAPTERS,
  },
};
export const SUBJECT_LABELS = Object.freeze(
  Object.fromEntries(Object.entries(SUBJECTS).map(([key, value]) => [key, value.label])),
);
// 「做题目」下面的学科并列项；「其他」放最后，收纳经济、商业、语言这类。
export const SUBJECT_ORDER = ["math", "chemistry", "physics", "biology", "general"];
// 新的老师对话开始时用的学科（F21 K3a）：学生不再选学科，一律以 general 开始，
// 由老师在第一轮回复里判断并写回。聊天已经是 dock 上独立的一个 tab、不挂靠学科，
// 所以这里只跟做题有关。App 里给书架、历史、报告做筛选的科目初值是 DEFAULT_SUBJECT，不是它。
export const DEFAULT_SOLVE_SUBJECT = "general";
// 顶栏科目行（筛选）不显示的页面。solve 是主页的老师对话：学生不选学科，新对话一律以 general 开始（F21 K3a）。
const SUBJECT_ROW_HIDDEN_TABS = ["help", "subscription", "backup", "memory", "mine", "settings", "chat", "teammates", "review", "notebooks", "solve"];
export const showsSubjectRow = (tab: string): boolean => !SUBJECT_ROW_HIDDEN_TABS.includes(tab);
// Old records without a subject were mathematics; do not reclassify historical data.
export const DEFAULT_SUBJECT = "math";
// 初中"科学"是物理+化学+生物合并计分的一门课，报告页可以额外看这三科合起来的汇总
export const SCIENCE_SUBJECTS = ["chemistry", "physics", "biology"];

// 学习卡片的科目是自由下拉选，不跟"做题助手"那套 SUBJECTS 绑定——
// 物理、生物还没有做题引导，但可以先用学习卡片背知识点
// 下拉里能选什么由服务端白名单决定，两边分开写过一次就已经漂移过（服务端曾漏掉「其他」）。
export const FLASHCARD_SUBJECTS: string[] = ["物理", "化学", "生物", "数学", "其他"].filter((label) =>
  (CARD_SUBJECTS as readonly string[]).includes(label),
);


