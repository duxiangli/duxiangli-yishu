/**
 * 易书示例作品《更漏亭》—— 全部为本仓库原创文本，仅用于首次启动时给作者一份
 * 结构完整、可直接打开编辑的样张（1 书 / 2 卷 / 5 章 / 角色 · 设定 · 地点 · 伏笔 · 章纲 · 档案 · 对话）。
 *
 * 与上游示例无任何文本或人物关系；改这里只需保持「字段结构完整 + 每章有正文」。
 */
import type {
  ChapterBlueprint,
  Character,
  Foreshadow,
  Location,
  Novel,
  NovelOutline,
  StoryArchive,
  Volume,
  VolumeOutline,
  WorldSetting,
} from "./types";

type NovelSeed = Omit<Novel, "id" | "createdAt" | "updatedAt" | "lastOpenedAt">;
type WorldSeed = Omit<WorldSetting, "id" | "novelId" | "createdAt" | "updatedAt">;
type LocationSeed = Omit<Location, "id" | "novelId" | "createdAt" | "updatedAt">;
type CharacterSeed = Omit<Character, "id" | "novelId" | "createdAt" | "updatedAt">;
type ForeshadowSeed = Omit<Foreshadow, "id" | "novelId" | "createdAt" | "updatedAt">;
type OutlineSeed = Omit<NovelOutline, "id" | "novelId" | "updatedAt">;
type VolumeOutlineSeed = Omit<VolumeOutline, "id" | "volumeId" | "novelId" | "updatedAt">;
type BlueprintSeed = Omit<ChapterBlueprint, "id" | "chapterId" | "novelId" | "updatedAt">;
type ArchiveSeed = Omit<StoryArchive, "id" | "novelId" | "chapterId" | "createdAt" | "updatedAt">;

export const DEMO_NOVEL: NovelSeed = {
  title: "更漏亭",
  subtitle: "打更的人只管报时，不管谁没应声",
  author: "易书示例",
  genre: "古风悬疑",
  tags: ["更夫", "旧城", "市井", "慢热"],
  synopsis:
    "旧城最后一任更夫陆知白，每晚沿九条巷子报时。某个三更，他听见本该空着的更漏亭里，有人比他早敲了一下梆子。",
  coverKey: "night",
  status: "serializing",
  wordGoal: 480000,
  targetChapters: 160,
  styleGuide:
    "第三人称限知，句子短，对话留半句；只写与梆子、巷子、时辰有关的细节；每章收在一个没敲响的时辰上。",
  pov: "第三人称限知",
  forbiddenWords: ["仿佛", "似乎", "不禁", "顿时"],
};

export const DEMO_VOLUMES: Array<{ title: string; summary: string }> = [
  { title: "第一卷 · 九巷", summary: "陆知白接下更楼的第一夜，发现九巷里有一户人家的灯，按规矩不该亮。" },
  { title: "第二卷 · 未报的时辰", summary: "为了补上一个被漏掉的时辰，他破了更夫守了三代的规矩。" },
];

export const DEMO_NOVEL_OUTLINE: OutlineSeed = {
  premise: "旧城最后一任更夫发现，更漏亭里有人在替他报时，而且报的是他漏掉的时辰。",
  theme: "该说的话没说出口，时间会不会替他补上。",
  tone: "夜露、石板、旧木头的味道；克制，不解释怪事。",
  mainPlot:
    "陆知白接手更楼 → 三更听见早一步的梆子 → 九巷第七户的灯该亮未亮 → 陶九说湿梆子不算报时 → 他决定补敲三更 → 登记簿上多出他自己的名字 → 他把梆子留在更漏亭，天亮才回更楼。",
  subplots: ["阿箬的灯油账本记着从没人来买过的四更油", "陶九三十年没打过三更", "更漏亭的石阶上总有一圈没干的湿痕"],
  characterArcs: [
    { character: "陆知白", arc: "从只按规矩报时，到愿意为一个没人应声的时辰破例" },
    { character: "阿箬", arc: "从替人记账，到替一个不在的人留一盏灯" },
    { character: "陶九", arc: "从守着规矩不说话，到承认自己当年也补过一个时辰" },
  ],
  worldRules: [
    "更夫沿九条巷子报时，一更一梆，不得跳巷、不得补时",
    "湿梆子发音发闷，闷声不算报时，须回更楼重取",
    "更漏亭只放更漏，夜里不留人",
  ],
  ending: "天亮前，陆知白把梆子留在更漏亭的石阶上。他没有敲最后一下，九巷却在那一声该响的时辰里同时熄了灯。",
  hooks: ["谁在更漏亭里替他报时", "登记簿上为什么会多出他的名字", "陶九那年补的是哪个时辰"],
};

export const DEMO_VOLUME_OUTLINES: VolumeOutlineSeed[] = [
  {
    summary: "立住更夫的职业规矩与九巷的地理，抛出「早一步的梆子」。",
    arcGoal: "让读者先信这套规矩，再看见规矩里有一处对不上。",
    keyEvents: ["第一夜独自打更", "三更听见早一步的梆子", "第七户的灯没亮", "湿梆子被陶九判为不算"],
    foreshadowPlan: ["埋：更漏亭石阶的湿痕", "埋：陶九从不打三更", "埋：登记簿多出一行空白"],
  },
  {
    summary: "陆知白违例补时，代价落在登记簿上。",
    arcGoal: "把「守规矩」变成「替别人承担一个时辰」。",
    keyEvents: ["决定补敲三更", "九巷同时熄灯", "陶九承认旧事", "梆子留在更漏亭"],
    foreshadowPlan: ["收：湿痕的来处", "收：空白行写的是谁", "留：更楼下一任更夫是谁"],
  },
];

/** 五章正文：全部非空，便于直接进编辑器、统计与 AI 上下文。 */
export const DEMO_CHAPTERS: Array<{
  title: string;
  content: string;
  summary: string;
  status: "draft" | "revising" | "done";
  volumeIndex: number;
}> = [
  {
    title: "第一章 三更梆子",
    status: "done",
    volumeIndex: 0,
    summary: "陆知白第一夜独自打更，走到更漏亭时听见里面有人比他早敲了一下梆子。",
    content: `<p>陆知白接更楼的第一夜，天没下雨，石板却是湿的。</p>
<p>他按陶九教的走：一更出楼，先东后西，九条巷子一条不落，一更一梆。梆子是老槐木的，握久了发热。</p>
<p>二更敲完，他在巷口站了一会儿，听自己的回声散掉。旧城的夜很实，声音撞在墙上不飘。</p>
<p>三更他到更漏亭。梆子举起来还没落下，亭子里先响了一声。</p>
<p>不重，也不急，像是有人替他把这一下敲了。</p>
<p>他站着没动。亭子里的更漏还在滴，刻度指着三更初。石阶上有一圈湿痕，形状像刚有人坐过。</p>
<p>陆知白把梆子放下，没敲。他在心里记了一笔：三更，未报。</p>`,
  },
  {
    title: "第二章 不亮的灯",
    status: "done",
    volumeIndex: 0,
    summary: "九巷第七户按规矩该亮灯却没亮；陆知白敲门，屋里只有一只停在子时的更漏。",
    content: `<p>九巷第七户是做灯油的。按旧例，更夫过巷，那户要留一盏灯，好让后面的人知道路没断。</p>
<p>这夜灯没亮。</p>
<p>陆知白在门口站了两个时辰的量，才抬手敲门。门没闩，一推就开。</p>
<p>屋里没人。桌上放着一只小更漏，沙停在子时，怎么晃都不动。</p>
<p>灶是凉的。灯芯剪得很齐，油盏满着。</p>
<p>他退出来，把门带上，站在巷子里听完三更最后的滴水声，才继续往西走。</p>
<p>回到更楼，登记簿摊在案上。他翻到今天这一页，看见子时那行下面，多了一行空白。</p>
<p>墨是新的。</p>`,
  },
  {
    title: "第三章 湿梆子",
    status: "revising",
    volumeIndex: 0,
    summary: "梆子受潮发闷，陶九判为不算报时；陆知白第一次意识到漏报要人来补。",
    content: `<p>梆子受了潮。敲下去是闷的，像敲在棉上。</p>
<p>陶九接过去，用拇指刮了刮木纹，说：闷声不算报时。</p>
<p>「那这一更怎么办。」</p>
<p>「回楼，重取，重敲。规矩里写着。」</p>
<p>陆知白没动。他想起更漏亭里那一声——不闷，很清。</p>
<p>「要是有人替我敲了呢。」</p>
<p>陶九看了他一眼，把梆子放回架上，说：那就不算你的。</p>
<p>那一夜陆知白来回走了两趟九巷。第二趟走到更漏亭，石阶上的湿痕淡了一半。</p>`,
  },
  {
    title: "第四章 补一个时辰",
    status: "draft",
    volumeIndex: 1,
    summary: "陆知白决定在四更补敲三更的梆子，规矩里没有这一条。",
    content: `<p>四更前，陆知白把梆子擦干，坐在更楼门槛上等。</p>
<p>他算过：三更没报，按规矩这一夜就缺一个时辰。缺了的时辰不会自己回来，只能有人补。</p>
<p>规矩里没写谁来补，也没写不许补。</p>
<p>四更他出了楼，没走东边，先往更漏亭。亭子里空的，更漏滴得很稳。</p>
<p>他举起梆子，敲了三下——不是四更的数，是三更的数。</p>
<p>声音出去，九条巷子一条一条静下来。第七户的灯，在他敲完之后亮了。</p>
<p>亮了一息，又灭。</p>`,
  },
  {
    title: "第五章 天亮前",
    status: "draft",
    volumeIndex: 1,
    summary: "补完的时辰没人应声；陆知白回到更楼，登记簿上多出自己的名字。",
    content: `<p>天快亮时，陆知白回到更楼。</p>
<p>登记簿还摊在案上。他翻到今夜那页，空白行里已经有了字，写得很平，像抄过很多遍：</p>
<p>三更，报。报者，陆知白。</p>
<p>他把梆子放在案角，没有坐下。窗外第一声鸡叫的时候，九巷的灯同时灭了。</p>
<p>陶九在里屋咳嗽了一声，说：你今天多报了一个时辰。</p>
<p>「补的。」</p>
<p>「补的也算你的。」</p>
<p>陆知白没再说话。他把梆子留在了更漏亭的石阶上，走回来时天已经白透了。</p>`,
  },
];

export const DEMO_CHARACTERS: CharacterSeed[] = [
  {
    name: "陆知白",
    aliases: ["陆更"],
    role: "protagonist",
    gender: "男",
    age: "二十四",
    identity: "旧城更楼最后一任更夫，陶九的徒弟",
    appearance: "个子高，走路很轻，手上常年一层木屑；梆子挂在左边腰上。",
    personality: "认死规矩，但认不过一件对不上的事；话少，问问题前先想一会儿。",
    goals: "把九巷每晚的时辰报满，弄清更漏亭里那一声是谁敲的。",
    secrets: "第一夜他其实听见了两次梆子，只报了一次。",
    arc: "从按规矩报时，到愿意为一个没人应声的时辰破例。",
    speechStyle: "短句，先报时辰再说话；急的时候反而更慢。",
    relations: [
      { targetId: "陶九", relation: "师父", note: "教他走巷的次序，却从不提三更" },
      { targetId: "阿箬", relation: "邻居", note: "替他补灯油，也替他记没人来买的账" },
    ],
    currentState: "登记簿上刚出现自己的名字；梆子留在更漏亭。",
    aiVisible: true,
    revealAtChapter: null,
    tags: ["主角", "更夫"],
    pinned: true,
  },
  {
    name: "阿箬",
    aliases: [],
    role: "supporting",
    gender: "女",
    age: "十九",
    identity: "九巷灯油铺的女儿，替人记账写信",
    appearance: "袖口总有油渍，头发用一根木簪别着，笑起来先低头。",
    personality: "热络，记性好，谁家几时买过灯油都记得。",
    goals: "把铺子撑到年底；弄明白账本上那笔四更油是谁买的。",
    secrets: "她替一个不在的人留着第七户的灯。",
    arc: "从替人记账，到替一个不在的人留一盏灯。",
    speechStyle: "语速快，喜欢反问；紧张时开始报数目。",
    relations: [{ targetId: "陆知白", relation: "邻居", note: "夜里替他留灯，白天收他的灯油钱" }],
    currentState: "账本上多出一笔没付的四更油。",
    aiVisible: true,
    revealAtChapter: null,
    tags: ["配角", "灯油"],
    pinned: false,
  },
  {
    name: "陶九",
    aliases: ["九爷"],
    role: "supporting",
    gender: "男",
    age: "六十一",
    identity: "更楼管事，教出过三任更夫",
    appearance: "背有点驼，右手少半节小指；说话前先清一下嗓子。",
    personality: "守规矩守到固执，但从不解释为什么。",
    goals: "把更楼交出去，把三十年前那件事带进土里。",
    secrets: "他年轻时补过一个时辰，代价是登记簿上多了一个名字。",
    arc: "从守着规矩不说话，到承认自己也破过例。",
    speechStyle: "只说半句，剩下的让人自己接。",
    relations: [{ targetId: "陆知白", relation: "徒弟", note: "把更楼和规矩一起交给他" }],
    currentState: "在里屋听着更声，数着徒弟今晚敲了几下。",
    aiVisible: true,
    revealAtChapter: null,
    tags: ["配角", "师父"],
    pinned: false,
  },
];

export const DEMO_WORLD: WorldSeed[] = [
  {
    parentId: null,
    title: "报时规矩",
    category: "rule",
    importance: "high",
    summary: "更夫沿九条巷子报时，一更一梆，不得跳巷、不得补时。",
    content:
      "九巷次序是老辈定的，先东后西。梆子受潮发闷不算报时，须回楼重取。补时没有明文禁止，但从来没人补过。",
    tags: ["核心设定"],
    aiVisible: true,
    revealAtChapter: null,
    orderIndex: 0,
    pinned: true,
  },
  {
    parentId: null,
    title: "梆子",
    category: "item",
    importance: "high",
    summary: "老槐木梆子，握久了发热；受潮会发闷。",
    content: "梆子只有一只，挂在更楼架上。闷声不算报时，所以更夫怀里的梆子必须是干的。",
    tags: ["道具"],
    aiVisible: true,
    revealAtChapter: null,
    orderIndex: 1,
    pinned: true,
  },
  {
    parentId: null,
    title: "更漏亭",
    category: "custom",
    importance: "medium",
    summary: "九巷中间的石亭，只放更漏，夜里不留人。",
    content: "亭子四面通风，石阶常年有一圈湿痕。更漏滴到三更初会停一息，老更夫都知道，没人说过为什么。",
    tags: ["地点", "异常"],
    aiVisible: true,
    revealAtChapter: null,
    orderIndex: 2,
    pinned: false,
  },
];

export const DEMO_LOCATIONS: LocationSeed[] = [
  {
    parentId: null,
    name: "九巷",
    aliases: ["旧城九巷"],
    kind: "town",
    importance: "high",
    summary: "旧城最里的一片巷子，九条巷首尾相接，绕一圈正好一更。",
    sensory: "石板常年潮；夜里只听见更声和滴水，偶尔有油灯的焦味。",
    layout: "东头连更楼，中间是更漏亭，西头第七户是灯油铺。",
    occupants: "灯油铺、几户老住户、更楼的更夫。",
    rules: "更夫过巷不歇脚；住户夜里留灯给更夫认路。",
    storyRole: "全部报时动作发生在这里。",
    currentState: "第七户的灯该亮未亮。",
    tags: ["主场景"],
    aiVisible: true,
    revealAtChapter: null,
    pinned: true,
  },
  {
    parentId: null,
    name: "更楼",
    aliases: [],
    kind: "building",
    importance: "medium",
    summary: "九巷东头的小楼，楼下放梆子与登记簿，楼上住人。",
    sensory: "木头味重，楼梯第三级会响；案上常年一盏冷茶。",
    layout: "下层案与架，上层一间卧房。",
    occupants: "陶九、陆知白。",
    rules: "梆子只在楼里取，不在巷子里修。",
    storyRole: "报时开始与结束的地方。",
    currentState: "登记簿摊开在案上，多出一行墨迹。",
    tags: ["据点"],
    aiVisible: true,
    revealAtChapter: null,
    pinned: false,
  },
];

export const DEMO_FORESHADOWS: ForeshadowSeed[] = [
  {
    title: "停在子时的更漏",
    description: "第七户桌上那只小更漏，沙停在子时，怎么晃都不动。",
    plantedChapterId: null,
    payoffChapterId: null,
    status: "planted",
    notes: "第二卷交代子时那户人家发生了什么",
  },
  {
    title: "登记簿的空白行",
    description: "子时那行下面多出一行空白，墨是新的。",
    plantedChapterId: null,
    payoffChapterId: null,
    status: "advanced",
    notes: "第五章揭示空白行会自己写字",
  },
  {
    title: "陶九不打三更",
    description: "陶九教了走巷次序，却从不提三更怎么敲。",
    plantedChapterId: null,
    payoffChapterId: null,
    status: "planted",
    notes: "第四章由陶九自己承认补过时",
  },
];

export const DEMO_BLUEPRINTS: BlueprintSeed[] = [
  {
    goal: "立住更夫的报时规矩与九巷地理，抛出「早一步的梆子」。",
    pov: "陆知白",
    conflict: "规矩要求他敲，但亭子里已经响过一声；敲了就是重复报时。",
    emotionalArc: "例行 → 停手 → 记下「未报」",
    scenes: [
      { id: "s1", title: "出楼", summary: "陆知白接过梆子，按陶九的次序出楼。", purpose: "交代职业与规矩", characters: ["陆知白"], location: "更楼", emotion: "平静" },
      { id: "s2", title: "更漏亭", summary: "三更举梆未落，亭内先响一声。", purpose: "抛出异常", characters: ["陆知白"], location: "更漏亭", emotion: "迟疑" },
      { id: "s3", title: "未报", summary: "他放下梆子，在登记簿记下未报。", purpose: "章末钩子", characters: ["陆知白"], location: "更楼", emotion: "不安" },
    ],
    plotPoints: ["第一夜独自打更", "三更早一步的梆子", "石阶湿痕"],
    hooks: ["谁在亭子里敲", "为什么不重敲"],
    suspense: "high",
    twist: "medium",
    targetWords: 2800,
    notes: "不要解释更漏亭，只写动作与声音。",
  },
  {
    goal: "把「该亮的灯没亮」变成具体的一户人家。",
    pov: "陆知白",
    conflict: "规矩要他继续走，但他想弄清第七户为什么没灯。",
    emotionalArc: "路过 → 停步 → 推门",
    scenes: [
      { id: "s1", title: "过巷", summary: "九巷第七户的灯没亮。", purpose: "制造缺口", characters: ["陆知白"], location: "九巷", emotion: "警觉" },
      { id: "s2", title: "推门", summary: "屋里没人，只有一只停摆的更漏。", purpose: "加深异常", characters: ["陆知白"], location: "第七户", emotion: "冷" },
      { id: "s3", title: "空白行", summary: "回楼发现登记簿多出一行空白。", purpose: "章末钩子", characters: ["陆知白"], location: "更楼", emotion: "发凉" },
    ],
    plotPoints: ["灯该亮未亮", "停在子时的更漏", "墨迹新的空白行"],
    hooks: ["第七户的人去哪了", "空白行是谁写的"],
    suspense: "high",
    twist: "low",
    targetWords: 2600,
    notes: "屋子里的东西要少，越少越冷。",
  },
  {
    goal: "用湿梆子把「漏报要人补」这条规则顶出来。",
    pov: "陆知白",
    conflict: "陶九判闷声不算，那就等于这一更彻底没人报。",
    emotionalArc: "求助 → 被判无效 → 反问",
    scenes: [
      { id: "s1", title: "闷声", summary: "梆子受潮，敲下去发闷。", purpose: "制造技术性阻碍", characters: ["陆知白", "陶九"], location: "更楼", emotion: "烦躁" },
      { id: "s2", title: "规矩", summary: "陶九说闷声不算报时。", purpose: "把规矩说死", characters: ["陆知白", "陶九"], location: "更楼", emotion: "压抑" },
      { id: "s3", title: "两趟", summary: "他走了两趟九巷，湿痕淡了一半。", purpose: "时间在走", characters: ["陆知白"], location: "九巷", emotion: "疲惫" },
    ],
    plotPoints: ["梆子受潮", "闷声不算", "湿痕变淡"],
    hooks: ["湿痕为什么变淡"],
    suspense: "medium",
    twist: "medium",
    targetWords: 2500,
    notes: "陶九只答半个问题，别让他解释背景。",
  },
  {
    goal: "主角第一次主动破例，代价开始显现。",
    pov: "陆知白",
    conflict: "规矩没写不许补，但补了就算他的。",
    emotionalArc: "权衡 → 下决心 → 敲下",
    scenes: [
      { id: "s1", title: "等四更", summary: "他把梆子擦干，坐在门槛上算时辰。", purpose: "把决定写出来", characters: ["陆知白"], location: "更楼", emotion: "沉" },
      { id: "s2", title: "补三更", summary: "四更前敲了三更的数。", purpose: "破例", characters: ["陆知白"], location: "更漏亭", emotion: "决绝" },
      { id: "s3", title: "灯亮一息", summary: "第七户的灯亮了一息又灭。", purpose: "回应与代价", characters: ["陆知白"], location: "九巷", emotion: "空" },
    ],
    plotPoints: ["决定补时", "三下梆子", "灯亮一息"],
    hooks: ["代价是什么"],
    suspense: "medium",
    twist: "high",
    targetWords: 2700,
    notes: "破例那一下要写得比平时更轻。",
  },
  {
    goal: "收束第一卷的疑问，把更大的问题留给下一卷。",
    pov: "陆知白",
    conflict: "登记簿已经写下了名字，他还能不能不认。",
    emotionalArc: "回楼 → 看见名字 → 沉默",
    scenes: [
      { id: "s1", title: "回楼", summary: "天快亮，他回到更楼。", purpose: "收束", characters: ["陆知白"], location: "更楼", emotion: "疲惫" },
      { id: "s2", title: "名字", summary: "空白行里写着「报者，陆知白」。", purpose: "兑现伏笔", characters: ["陆知白", "陶九"], location: "更楼", emotion: "凉" },
      { id: "s3", title: "留在石阶上", summary: "他把梆子留在更漏亭，走回天亮。", purpose: "留白", characters: ["陆知白"], location: "更漏亭", emotion: "空" },
    ],
    plotPoints: ["名字出现", "陶九承认补过时", "梆子留下"],
    hooks: ["下一任更夫是谁", "更漏亭里到底有没有人"],
    suspense: "high",
    twist: "medium",
    targetWords: 2900,
    notes: "结尾不解释、不总结，停在动作上。",
  },
];

/** 前两章的故事档案：给「吃书体检」与 AI 上下文一份可用样例。 */
export function demoArchives(): ArchiveSeed[] {
  return [
    {
      chapterTitle: "第一章 三更梆子",
      orderIndex: 1,
      chapterSummary:
        "陆知白第一夜独自打更，走完东边三条巷。到更漏亭时，亭内先响了一声梆子。他没有重敲，记下「三更未报」，注意到石阶上一圈湿痕。",
      characterStates: [
        { name: "陆知白", state: "更漏亭外，梆子未落", changes: "从照规矩做事，到第一次对规矩起疑" },
        { name: "陶九", state: "在更楼里屋", changes: "未登场，但已把次序教完" },
      ],
      settingStates: [{ title: "更漏亭", state: "更漏滴到三更初停了一息，石阶有湿痕" }],
      ledger: [{ name: "梆子", delta: "0", balance: "仍在陆知白手中", note: "三更未敲" }],
      timeline: [{ storyTime: "第一夜 · 三更", event: "更漏亭内先响了一声梆子" }],
      foreshadows: [{ title: "石阶湿痕", status: "planted", note: "章末首次出现，形状像刚有人坐过" }],
      conflicts: [{ topic: "该不该重敲三更", detail: "规矩要求他敲，但亭子里已经响过一声；他选择记下未报。", status: "pending" }],
      status: "fresh",
      sourceWordCount: 0,
      generatedBy: "ai",
      model: "",
    },
    {
      chapterTitle: "第二章 不亮的灯",
      orderIndex: 2,
      chapterSummary:
        "九巷第七户按例该留灯却没亮。陆知白推门，屋里无人，桌上小更漏停在子时。回楼后，登记簿子时那行下面多出一行新墨的空白。",
      characterStates: [
        { name: "陆知白", state: "从第七户退出来，继续往西走", changes: "开始把异常记成账" },
        { name: "阿箬", state: "未出场", changes: "账本上多出一笔四更油" },
      ],
      settingStates: [{ title: "第七户", state: "灶凉，灯芯剪齐，油盏满" }],
      ledger: [{ name: "灯油", delta: "+0", balance: "油盏满而未点", note: "与账本不符" }],
      timeline: [{ storyTime: "第一夜 · 子时后", event: "登记簿出现空白行" }],
      foreshadows: [{ title: "登记簿空白行", status: "advanced", note: "墨是新的，位置在子时之后" }],
      conflicts: [{ topic: "第七户的人去哪了", detail: "屋内灶凉、油盏满、灯芯剪齐，小更漏停在子时。", status: "pending" }],
      status: "fresh",
      sourceWordCount: 0,
      generatedBy: "ai",
      model: "",
    },
  ];
}

/** 初次启动时的一段示例对话：让「AI 助手」页不是空的。 */
export const DEMO_CHAT = {
  title: "三更那声梆子",
  userMessage: "第一章里我没写他为什么没重敲，你觉得要不要补一句？",
  assistantMessage:
    "先别补。\n\n现在的处理是对的：他放下梆子、记了一笔「三更未报」，读者自己会算这笔账——规矩要求他敲，可亭子里已经响过。把原因说出来，反而替读者做了判断。\n\n三个可以加固的地方：\n1. 让「未报」这两个字写得更费劲一点（比如墨洇开），暗示这不是随手一记。\n2. 石阶湿痕只在章末出现一次就够，别解释形状。\n3. 回楼时加一个他平时会做、今晚没做的动作（比如擦梆子），让读者察觉他心已经乱。\n\n要不要我按这个思路出两版改法：一版更冷，一版让陶九提前露面？",
};
