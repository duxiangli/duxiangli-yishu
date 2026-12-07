/**
 * M-2 内置离线历史梗与典故精选包（零外网即可按年代/分组/题材浏览与批量选入）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import type { MemeHistoryCatalogItem, MemeHistoryCategory, MemeHistoryGroup } from "@/lib/types";

export const BUILTIN_HISTORY_MEME_CATALOG: readonly MemeHistoryCatalogItem[] = [
  // 1. 2010s 经典网络梗
  {
    id: "hist_2010s_zhenxiang",
    title: "真香定律",
    summary: "前脚立下誓言绝不妥协，后脚立刻打脸顺从的反转笑点。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["都市", "轻喜剧", "日常吐槽"],
    usageContext: "适合傲娇角色或反派立场极速翻转，制造强烈前后反差。",
    sampleDialogue: "“我就算饿死也绝不吃你一口软饭——嗯，这碗蟹黄拌面再来一勺。”",
  },
  {
    id: "hist_2010s_honghuang",
    title: "洪荒之力",
    summary: "形容倾尽全力、把压箱底能量全部掏出来的夸张表达。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["都市", "玄幻", "竞技"],
    usageContext: "用于主角拼尽全力完成某件小事或险胜后的自我调侃。",
    sampleDialogue: "“别催了，我刚才已经使出洪荒之力才把这份方案敲完。”",
  },
  {
    id: "hist_2010s_xiaochuan",
    title: "友谊的小船说翻就翻",
    summary: "调侃原本要好的关系因一件鸡毛蒜皮的小事瞬间破裂。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["都市", "校园", "群像"],
    usageContext: "适合死党互损、利益微调时的轻快拌嘴。",
    sampleDialogue: "“吃独食不带我，咱俩这友谊的小船今天算是彻底翻沟里了。”",
  },
  {
    id: "hist_2010s_foxie",
    title: "佛系青年",
    summary: "不争不抢、随遇而安、看淡胜负的松弛人生态度。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["都市", "职场", "咸鱼流"],
    usageContext: "塑造淡定躺平型配角或反内卷主角的口头禅。",
    sampleDialogue: "“升职加薪全凭缘分，我这人向来佛系，不跟他们卷。”",
  },
  {
    id: "hist_2010s_dagongren",
    title: "打工人",
    summary: "职场人对自身奔波谋生处境的自嘲与共情称呼。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["都市", "职场", "现代"],
    usageContext: "适合早高峰通勤、加班吐槽、同病相怜的同事对话。",
    sampleDialogue: "“早安打工人，今天也在替老板实现梦想的路上狂奔。”",
  },
  {
    id: "hist_2010s_lanshou",
    title: "蓝瘦香菇",
    summary: "谐音“难受想哭”，带一点委屈又搞笑的轻度卖惨语气。",
    era: "2010s",
    category: "historical_internet",
    group: "internet_2010s",
    genreTags: ["校园", "轻喜剧", "日常"],
    usageContext: "适合角色遭遇小倒霉事时故作委屈地博取同情。",
    sampleDialogue: "“刚充的月卡忘了领，我现在真的有点蓝瘦香菇。”",
  },

  // 2. 2020–2025 热门热梗
  {
    id: "hist_2020s_songchigan",
    title: "松弛感",
    summary: "面对突发状况或压力时依然从容淡定、不紧绷的气质状态。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["都市", "职场", "言情"],
    usageContext: "用于称赞大佬临危不乱，或反讽强装镇定的角色。",
    sampleDialogue: "“天塌下来还能先喝口冰美式，你这松弛感我是真服气。”",
  },
  {
    id: "hist_2020s_qingxujiazhi",
    title: "情绪价值",
    summary: "通过倾听、夸赞与共情给对方带来的心理舒适与愉悦感。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["都市", "言情", "职场"],
    usageContext: "适合描绘高情商社交、恋爱互动或彩虹屁捧场。",
    sampleDialogue: "“事儿没办成多少，但你这波情绪价值给得是真拉满。”",
  },
  {
    id: "hist_2020s_caotaibanzi",
    title: "草台班子",
    summary: "调侃看似光鲜庞大的机构或组织内部其实全靠临场凑合运转。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["职场", "都市", "悬疑", "轻喜剧"],
    usageContext: "揭露大公司、大宗门或反派组织表面威严实则混乱的反差。",
    sampleDialogue: "“以前觉得总堂深不可测，进来一看，世界果然是个巨大的草台班子。”",
  },
  {
    id: "hist_2020s_dianzizhacai",
    title: "电子榨菜",
    summary: "吃饭、摸鱼时必配的下饭视频、小说或八卦谈资。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["都市", "日常", "校园"],
    usageContext: "适合吃瓜群众围观热闹或角色饭桌闲聊。",
    sampleDialogue: "“他们俩天天在茶水间斗嘴，简直是我中午的固定电子榨菜。”",
  },
  {
    id: "hist_2020s_yilaoshi",
    title: "已老实求放过",
    summary: "折腾一番吃瘪后迅速认怂服软的幽默求饶句式。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["轻喜剧", "都市", "游戏"],
    usageContext: "适合角色越级挑战失败或恶作剧被抓包后的光速滑跪。",
    sampleDialogue: "“哥，真不皮了，已老实求放过，下回再也不敢抢你人头。”",
  },
  {
    id: "hist_2020s_babiq",
    title: "芭比Q了",
    summary: "谐音“完蛋了/彻底烧焦了”，带喜剧色彩的危机感叹。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["都市", "校园", "游戏"],
    usageContext: "适合意外闯祸、计划翻车瞬间脱口而出的惊呼。",
    sampleDialogue: "“完了完了，导师正好推门进来，咱俩这回彻底芭比Q了。”",
  },
  {
    id: "hist_2020s_juejuezi",
    title: "绝绝子",
    summary: "夸张表达“太绝了/好到离谱”，也可用于阴阳怪气反讽。",
    era: "2020s",
    category: "historical_internet",
    group: "trending_2020_2025",
    genreTags: ["都市", "言情", "群像"],
    usageContext: "适合活波配角彩虹屁，或对离谱操作的戏谑吐槽。",
    sampleDialogue: "“这操作真是绝绝子，硬生生把一手好牌打得稀碎。”",
  },

  // 3. 历史/古代市井与官场俗语典故
  {
    id: "hist_idiom_moxuyou",
    title: "莫须有",
    summary: "源自南宋秦桧构陷岳飞的典故，指毫无实据却强行罗织罪名。",
    era: "classic",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["古言", "权谋", "历史", "仙侠"],
    usageContext: "适合朝堂构陷、宗门冤案或职场欲加之罪的冷峻讽刺。",
    sampleDialogue: "“大人仅凭一句莫须有便要锁拿朝廷命官，未免太急了些。”",
  },
  {
    id: "hist_idiom_zhiluweima",
    title: "指鹿为马",
    summary: "源自赵高试探群臣的典故，形容权势者公然颠倒黑白、测试站队。",
    era: "classic",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["历史", "权谋", "职场", "古言"],
    usageContext: "适合描绘权臣施压、上级强行拍板要求众人附和的名场面。",
    sampleDialogue: "“殿上众人岂会不知鹿马之别？不过是看谁敢不顺着相爷的话说罢了。”",
  },
  {
    id: "hist_idiom_qingjunruweng",
    title: "请君入瓮",
    summary: "源自唐代周兴与来俊臣典故，以对方设下的毒计反治其身。",
    era: "classic",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["权谋", "悬疑", "古言", "爽文"],
    usageContext: "适合主角识破圈套后反手设局，让反派自食其果的高燃反杀。",
    sampleDialogue: "“既是你亲口定下的规矩，今日便请君入瓮，自己先尝尝滋味。”",
  },
  {
    id: "hist_idiom_hongmenyan",
    title: "鸿门宴",
    summary: "表面设宴款待、实则暗藏杀机与逼宫试探的险局。",
    era: "classic",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["历史", "权谋", "武侠", "都市"],
    usageContext: "适合赴约前夕的紧张铺垫或席间机锋暗涌的谈判戏。",
    sampleDialogue: "“这桌酒菜怕是鸿门宴，去可以，但后路必须先留好。”",
  },
  {
    id: "hist_idiom_huabing",
    title: "画饼充饥",
    summary: "源自三国卢毓典故，讽刺只给空头承诺却不兑现实惠。",
    era: "ming_qing",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["历史", "职场", "都市", "官场"],
    usageContext: "古今通用，既可写官场空许封赏，也可讽刺老板画大饼。",
    sampleDialogue: "“掌柜的莫再画饼充饥了，先把上月的工钱结清再谈来年分红。”",
  },
  {
    id: "hist_idiom_shajijinghou",
    title: "杀鸡儆猴",
    summary: "明清市井与官场常用俗语，借惩治出头者来震慑其余观望之人。",
    era: "ming_qing",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["权谋", "历史", "武侠", "宅斗"],
    usageContext: "适合新官上任立威、家主整顿内宅或宗主压服长老。",
    sampleDialogue: "“他哪是真要拿这小厮问罪，分明是借题发挥，杀鸡儆猴给二房看。”",
  },
  {
    id: "hist_idiom_mingxiuzhandao",
    title: "明修栈道暗度陈仓",
    summary: "正面大张旗鼓做佯攻吸引视线，暗中另辟蹊径直取要害。",
    era: "classic",
    category: "historical_idiom",
    group: "ancient_idiom",
    genreTags: ["权谋", "历史", "商战", "悬疑"],
    usageContext: "适合兵法计谋、商业并购或双线伏笔揭晓时刻。",
    sampleDialogue: "“明面上盯紧东市货栈，暗地里却把粮草从水路运走了，好一招暗度陈仓。”",
  },

  // 4. 网文通用剧情/吐槽梗
  {
    id: "hist_trope_kongburusi",
    title: "恐怖如斯",
    summary: "玄幻网文经典围观惊叹语，形容强者实力或战果远超常人想象。",
    era: "classic",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["玄幻", "仙侠", "爽文", "轻喜剧"],
    usageContext: "既可正经烘托震撼场面，也常用于现代/反套路文中的幽默自嘲。",
    sampleDialogue: "“一拳震碎三丈玄石，此子年方十八竟已恐怖如斯！”",
  },
  {
    id: "hist_trope_ciziduanbukeliu",
    title: "此子断不可留",
    summary: "反派长老见主角天赋异禀后必发的经典杀意台词，往往自带反派翻车 Flag。",
    era: "classic",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["玄幻", "仙侠", "反套路"],
    usageContext: "适合反派密谋、或者主角听见后精准预判反派下一步动作。",
    sampleDialogue: "“眼神一冷，他几乎能听见对面长老心里那句‘此子断不可留’。”",
  },
  {
    id: "hist_trope_daoxiliangqi",
    title: "倒吸一口凉气",
    summary: "围观群众震惊时的标志性反应动作，网文界公认的“全球变暖元凶”。",
    era: "classic",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["玄幻", "轻喜剧", "反套路"],
    usageContext: "适合调侃围观路人反应，或作为轻喜剧里的元叙事幽默。",
    sampleDialogue: "“四周众人齐刷刷倒吸一口凉气，屋里温度仿佛都降了两度。”",
  },
  {
    id: "hist_trope_moqishaonianqiong",
    title: "莫欺少年穷",
    summary: "经典逆袭宣言，受辱之际立下誓言终有一日凭实力讨回公道。",
    era: "classic",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["玄幻", "爽文", "都市", "励志"],
    usageContext: "适合主角低谷反击、立下三年之约或戏谑致敬经典桥段。",
    sampleDialogue: "“今日你撕毁婚书，他日莫怪风云变色——三十年河东，莫欺少年穷！”",
  },
  {
    id: "hist_trope_tuihunliu",
    title: "退婚流开局",
    summary: "开篇遭遇未婚妻登门退婚、借此激发主角逆袭主线的经典网文模板。",
    era: "classic",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["玄幻", "反套路", "轻喜剧", "穿书"],
    usageContext: "适合穿书/系统流主角识别剧情套路时的精准吐槽。",
    sampleDialogue: "“手里攥着一纸休书，门外还站着高傲表小姐，这标准退婚流开局我熟。”",
  },
  {
    id: "hist_trope_chongsheng_baojie",
    title: "重生之我在豪门当保洁",
    summary: "调侃短剧与网文高频使用的“重生 + 反差身份 + 豪门打脸”万能标题模板。",
    era: "2020s",
    category: "historical_internet",
    group: "webnovel_trope",
    genreTags: ["都市", "轻喜剧", "爽文", "吐槽"],
    usageContext: "适合现代角色调侃荒诞剧本、职场八卦或离谱巧合。",
    sampleDialogue: "“这剧情离谱得像极了《重生之我在豪门当保洁》，下一秒是不是该亮出千亿黑卡了？”",
  },
];

export function listHistoryCatalog(input: {
  era?: string;
  category?: string;
  group?: string;
  genre?: string;
  q?: string;
  importedKeys?: Set<string>;
  dedupKeyFn?: (title: string) => string;
} = {}): MemeHistoryCatalogItem[] {
  const era = input.era?.trim().toLowerCase() || "";
  const category = input.category?.trim().toLowerCase() || "";
  const group = input.group?.trim().toLowerCase() || "";
  const genre = input.genre?.trim().toLowerCase() || "";
  const q = input.q?.trim().toLowerCase() || "";

  return BUILTIN_HISTORY_MEME_CATALOG.filter((item) => {
    if (era && era !== "all" && item.era.toLowerCase() !== era) return false;
    if (category && category !== "all" && item.category.toLowerCase() !== category) return false;
    if (group && group !== "all" && item.group.toLowerCase() !== group) return false;
    if (genre && genre !== "all") {
      const hasGenre = item.genreTags.some((g) => g.toLowerCase().includes(genre));
      if (!hasGenre) return false;
    }
    if (q) {
      const hay = `${item.title} ${item.summary} ${item.usageContext} ${item.genreTags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).map((item) => {
    const dk = input.dedupKeyFn ? input.dedupKeyFn(item.title) : item.title.trim().toLowerCase();
    return {
      ...item,
      alreadyImported: input.importedKeys ? input.importedKeys.has(dk) : false,
    };
  });
}

export function getHistoryCatalogByIds(ids: string[]): MemeHistoryCatalogItem[] {
  const wanted = new Set(ids.map((id) => id.trim()).filter(Boolean));
  return BUILTIN_HISTORY_MEME_CATALOG.filter((item) => wanted.has(item.id));
}

export function mapCatalogCategoryLabel(category: MemeHistoryCategory): string {
  switch (category) {
    case "historical_idiom":
      return "历史典故";
    case "historical_internet":
      return "经典历史梗";
    case "trending":
      return "实时热梗";
    default:
      return "手工热梗";
  }
}
