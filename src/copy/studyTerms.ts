import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/**
 * 存进数据的中文标识符 → 显示名（计划 §3.2）。
 * 键是写进错题、卡片、云备份和 AI 分类结果里的原值，**不能改**；这里只决定界面上怎么显示。
 * 用 src/i18n/terms.ts 的 displayTerm() 读取；不在表里的值（用户自己起的名字、AI 生成的细分）原样显示。
 */
const zh = {
  // 学科标签（学习卡片的 subject 存的就是它们）
  "数学": "数学", "物理": "物理", "化学": "化学", "生物": "生物", "其他": "其他", "全部": "全部",
  "综合复习": "综合复习",
  // 错因
  "审题错误": "审题错误", "公式记错": "公式记错", "计算错了": "计算错了", "思路没想到": "思路没想到",
  // 未整理
  "未分类": "未分类", "未填写": "未填写",
  // 数学章节
  "一元二次方程": "一元二次方程", "二次函数": "二次函数", "圆": "圆", "相似": "相似", "锐角三角函数": "锐角三角函数",
  "概率与统计": "概率与统计", "旋转与对称": "旋转与对称", "投影与视图": "投影与视图",
  // 化学章节
  "物质的构成（分子原子离子）": "物质的构成（分子原子离子）", "元素与化学式": "元素与化学式", "质量守恒与化学方程式": "质量守恒与化学方程式",
  "溶液与溶质质量分数": "溶液与溶质质量分数", "酸和碱": "酸和碱", "盐与化肥": "盐与化肥", "金属与金属材料": "金属与金属材料",
  "燃烧与燃料": "燃烧与燃料", "化学实验基本操作": "化学实验基本操作", "化学计算": "化学计算",
  // 物理章节
  "力与运动": "力与运动", "压强与浮力": "压强与浮力", "简单机械与功": "简单机械与功", "内能与热机": "内能与热机",
  "电流电路与欧姆定律": "电流电路与欧姆定律", "电功率与安全用电": "电功率与安全用电", "电与磁": "电与磁",
  "光的反射与折射": "光的反射与折射", "声现象": "声现象", "能源与可持续发展": "能源与可持续发展",
  // 生物章节
  "细胞的结构与功能": "细胞的结构与功能", "生物的营养（消化与吸收）": "生物的营养（消化与吸收）", "呼吸作用与呼吸系统": "呼吸作用与呼吸系统",
  "循环系统与血液": "循环系统与血液", "神经调节与激素调节": "神经调节与激素调节", "生殖与发育": "生殖与发育", "遗传与变异": "遗传与变异",
  "生态系统与环境": "生态系统与环境", "动植物的分类与多样性": "动植物的分类与多样性", "健康与传染病": "健康与传染病",
} as const;

const en: CopyShape<typeof zh> = {
  "数学": "Math", "物理": "Physics", "化学": "Chemistry", "生物": "Biology", "其他": "Other", "全部": "All",
  "综合复习": "Mixed review",
  "审题错误": "Misread the question", "公式记错": "Wrong formula", "计算错了": "Calculation error", "思路没想到": "Missed the approach",
  "未分类": "Unclassified", "未填写": "No cause yet",
  "一元二次方程": "Quadratic equations", "二次函数": "Quadratic functions", "圆": "Circles", "相似": "Similarity", "锐角三角函数": "Trigonometric ratios",
  "概率与统计": "Probability & statistics", "旋转与对称": "Rotation & symmetry", "投影与视图": "Projections & views",
  "物质的构成（分子原子离子）": "Structure of matter (molecules, atoms, ions)", "元素与化学式": "Elements & formulas", "质量守恒与化学方程式": "Conservation of mass & equations",
  "溶液与溶质质量分数": "Solutions & mass fraction", "酸和碱": "Acids & bases", "盐与化肥": "Salts & fertilizers", "金属与金属材料": "Metals & materials",
  "燃烧与燃料": "Combustion & fuels", "化学实验基本操作": "Basic lab skills", "化学计算": "Chemical calculations",
  "力与运动": "Force & motion", "压强与浮力": "Pressure & buoyancy", "简单机械与功": "Simple machines & work", "内能与热机": "Internal energy & heat engines",
  "电流电路与欧姆定律": "Circuits & Ohm's law", "电功率与安全用电": "Electric power & safety", "电与磁": "Electricity & magnetism",
  "光的反射与折射": "Reflection & refraction", "声现象": "Sound", "能源与可持续发展": "Energy & sustainability",
  "细胞的结构与功能": "Cell structure & function", "生物的营养（消化与吸收）": "Nutrition (digestion & absorption)", "呼吸作用与呼吸系统": "Respiration",
  "循环系统与血液": "Circulation & blood", "神经调节与激素调节": "Nervous & hormonal control", "生殖与发育": "Reproduction & development", "遗传与变异": "Heredity & variation",
  "生态系统与环境": "Ecosystems & environment", "动植物的分类与多样性": "Classification & biodiversity", "健康与传染病": "Health & infectious disease",
};

export const studyTermsCopy = pickCopy("studyTerms", { zh, en });
