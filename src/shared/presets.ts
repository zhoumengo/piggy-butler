import type { AiProviderPreset, EntryType, StorageZoneInput } from "./types";

export const mortgageRatePresets = [
  { id: "fund_first_short", name: "首套公积金 · 5 年及以下", rate_milli_pct: 2100 },
  { id: "fund_first_long", name: "首套公积金 · 5 年以上", rate_milli_pct: 2600 },
  { id: "fund_second_short", name: "二套公积金 · 5 年及以下", rate_milli_pct: 2525 },
  { id: "fund_second_long", name: "二套公积金 · 5 年以上", rate_milli_pct: 3075 },
  { id: "lpr_long", name: "5 年期以上 LPR 基准参考", rate_milli_pct: 3500 },
  { id: "commercial_first", name: "首套商贷参考", rate_milli_pct: 3100 },
  { id: "commercial_second", name: "二套商贷参考", rate_milli_pct: 3400 },
] as const;

export const defaultStorageZones = [
  { name: "冰箱冷藏", temp_type: "chilled", expiry_warn_days: 2, best_before_warn_days: 1 },
  { name: "冰箱冷冻", temp_type: "frozen", expiry_warn_days: 7, best_before_warn_days: 7 },
  { name: "冰柜", temp_type: "deep_freeze", expiry_warn_days: 14, best_before_warn_days: 14 },
  { name: "常温保存", temp_type: "ambient", expiry_warn_days: 7, best_before_warn_days: 7 },
] as const satisfies readonly Omit<StorageZoneInput, "sort_order">[];

export const defaultFoodCategories = [
  "肉禽蛋", "海鲜水产", "蔬菜", "水果", "速冻半成品", "奶制品饮料", "零食干货", "熟食剩菜", "调味料", "其他",
] as const;
export const quickShelfLifeDays = [3, 7, 14, 30, 90, 180] as const;

export const defaultMembers = [
  { name: "成员A", color: "#2563EB" },
  { name: "成员B", color: "#F59E0B" },
  { name: "家庭共用", color: "#10B981" },
] as const;

interface SeedCategory {
  type: EntryType;
  name: string;
  color: string;
  subtags: readonly string[];
}

export const defaultCategories = [
  { type: "expense", name: "食物", color: "#E68D53", subtags: ["外卖", "买菜", "餐厅聚餐", "零食饮料", "水果"] },
  { type: "expense", name: "住房", color: "#458779", subtags: ["房租", "房贷", "水电燃气", "物业宽带", "家居维修"] },
  { type: "expense", name: "交通", color: "#4C88B6", subtags: ["公共交通", "打车", "加油充电", "停车保养"] },
  { type: "expense", name: "购物", color: "#C9788F", subtags: ["日用百货", "服饰鞋包", "数码家电", "美妆护肤"] },
  { type: "expense", name: "娱乐休闲", color: "#9578AD", subtags: ["影音会员", "旅游出行", "运动健身", "游戏爱好"] },
  { type: "expense", name: "医疗健康", color: "#59A093", subtags: ["看病挂号", "买药保健", "体检保险"] },
  { type: "expense", name: "教育成长", color: "#B19152", subtags: ["书籍课程", "孩子教育", "考试培训"] },
  { type: "expense", name: "人情往来", color: "#C16F5E", subtags: ["红包礼金", "请客送礼", "孝敬长辈"] },
  { type: "expense", name: "其他支出", color: "#788898", subtags: ["杂项支出"] },
  { type: "income", name: "工资薪金", color: "#33886A", subtags: ["基本工资", "绩效奖金", "年终奖"] },
  { type: "income", name: "副业兼职", color: "#5087A6", subtags: ["兼职收入", "项目外包"] },
  { type: "income", name: "投资理财", color: "#879349", subtags: ["存款利息", "基金股票", "租金收入"] },
  { type: "income", name: "其他收入", color: "#8C81A9", subtags: ["报销退款", "红包礼金", "闲置变现"] },
] as const satisfies readonly SeedCategory[];

export const aiProviderPresets = [
  { id: "deepseek", name: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "qwen", name: "通义千问", base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "kimi", name: "Kimi (Moonshot)", base_url: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { id: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "siliconflow", name: "硅基流动", base_url: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3" },
  { id: "ollama", name: "本地 Ollama", base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  { id: "custom", name: "自定义", base_url: "", model: "" },
] as const satisfies readonly AiProviderPreset[];
