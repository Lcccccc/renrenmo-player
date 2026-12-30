# 怪物与 BOSS 视觉重塑

本目录最初产出造型概念图与资源清单；当前已落地 P0 的**裂隙古龙·烬渊**（`ancientDragon` 与 `dragonYoung` 两个 GLB），其余概念待后续按 P1/P2 推进。

## 已落地：裂隙古龙·烬渊（P0）

- 生成脚本：`tools/models/build-rift-dragon.mjs`（`pnpm --dir tools/models build:dragons` 或 `node tools/models/build-rift-dragon.mjs`），输出并更新 `packages/client/public/models/monster_ancientDragon.glb` 与 `monster_dragonYoung.glb`，同时回写 `creatures-manifest.json` 的生成器哈希、面数、体积与动作列表。
- 纹理与模型结构（暗黑炭鳞贴图版）：19 个动画部件节点（量化后含网格节点共 37 节点）、41,748 三角、13 种 PBR 材质（带鳞片反照率/法线/自发光贴图的 `Scale`、浅鳞、暗甲、双面翼膜、骨角、利爪、牙、口腔、眼窝、余烬、高温余烬、眼睛）；包含 `Body`、`Neck0–3`、`Head`、`Jaw`、`WingL/WingR`、四肢、`Tail0–4`。无蒙皮，由节点动画直接驱动；`Head` 节点供头像离线取景。内嵌 3 张 512 JPEG 贴图：冷炭色龙鳞反照率（保留熔岩裂隙暖橙像素，由 `tools/models/prepare-dragon-textures.mjs` 从 `tools/models/dragon-textures/*-source.png` 生成）、Sobel 法线和暖棕琥珀翼膜贴图。
- 细节构成：宽厚胸肩、收紧腰胯的躯干加肌肉体块，分节腹甲、背棘与侧身鳞甲片；胸腹中线、左右主裂脉与侧胁贯穿裂脉组成熔岩纹路；头部含眉骨、颧骨、嵌进眼窝的橙红竖瞳与眼睑、鼻孔、唇线、长短交错的上下颌牙列与上颌大獠牙、深炭色带环脊后掠主龙角、副角与扇形骨冠；双翼加大后掠并带破边、下垂弧度、扇形内凹、细脉与关节结节；四肢更短更粗，带肌肉、肘/膝棘、腿侧鳞甲、加大四趾利爪与后跟距；尾尖有刃状棘簇。顶点位置与法线经 `KHR_mesh_quantization` 量化压缩，单只 GLB 约 938 KB（915.9 KiB）。
- 动作槽位：`Idle`、`Move`（飞行动画）、`Walk`、`Attack`、`Hit`、`Cast`、`Death`，与客户端按名称查找的动作一致；`ancientDragon` 约 4.32 米高，`dragonYoung` 约 3.76 米高，碰撞半径与技能数值未改动。`creatureLooks.json` 中 `ancientDragon` 21–30 级改为暖炭色 `tone` 配熔岩橙/琥珀 `accent`，避免等级染色把贴图染成蓝紫或洋红。
- 头像：`build-portraits.mjs` 的 `portrait-scene.ts` 已支持按节点层级筛选无蒙皮的 `Head` 后代网格；`build-portraits.mjs` 改为先静态打包头像页再离线渲染，避免开发服务器首次优化/监听拖慢。已重新生成 41 张头像（合计 484.1 KiB）。
- 验证：`packages/client/test/creatureSkinAssets.test.ts` 核对古龙刚性节点、41,748 面数、内嵌贴图数量、动作通道与生成器哈希，并放宽无蒙皮模型断言；`monsterPortraitAssets.test.ts` 核对新的头像与 GLB 哈希。`creatureSkinAssets`、`monsterPortraitAssets`、`creatureMaterials`、`entityAnimation` 共 97 项测试通过，`pnpm typecheck`、`pnpm build` 通过；已在本地预览服传送到南三桥巨龙处核对实机加载与外观（无页面异常）。验收预览图见 `docs/acceptance/rift-dragon/views.png`、`young-views.png` 与 `ingame.png`（均为炭鳞贴图版重渲染）。
- 待同步：本机没有 `renrenmmo-3dview` 图鉴/素材库仓库，程序化生成器暂存在游戏仓库 `tools/models/`，尚未按双仓约定迁入素材库并核对预览；其余 7 个怪物/首领概念资源（封门石将、钟台旧将、未归守将、残灯哨兵、封门石卫、裂隙亲卫、余烬猎犬）尚未开始制作。

## 现状与目标

- 除已替换的 `ancientDragon` / `dragonYoung` 外，现有怪物来自 Quaternius `Ultimate Monsters` / `Ultimate Animated Animals`，其中旧版奇幻龙模型头大、四肢短、卡通感强，玩家第一眼认不出是上古巨龙。副本首领则多为 `demon`、`mushroomKing`、`slime` 等既有小怪放大复用，缺少“首领专属”轮廓。
- 目标：保留当前游戏的橄榄墨绿、暖金、裂隙余烬配色与中低多边形游戏风格，但把比例从 Q 版改成偏写实暗黑奇幻：头身比更修长，轮廓更鲜明，首领和普通怪、不同首领之间一眼可区分。
- 可读性优先：在现有俯视 3/4 镜头、最大约 15 米交战视距下，靠轮廓、主色和发光部位区分，而不是靠贴图细节堆砌。

## BOSS 概念

| 游戏内定位 | 概念名称 | 造型关键词 | 配色 | 动作与玩法衔接 |
| --- | --- | --- | --- | --- |
| 村口 / 南三桥远古巨龙 | **裂隙古龙·烬渊**（已落地） | 修长爬行类巨龙、长颈长尾、四肢粗壮带利爪、破旧大翼、后掠王冠角、胸腹熔岩裂隙 | 炭黑鳞片、暖金/熔岩橙余烬、暗橄榄背景 | 新模型提供 `Idle / Move / Walk / Attack / Hit / Cast / Death` 槽位，继续接入现有震地、烈焰吐息、扫尾与飞行姿态 |
| 未归之门 / 百相戏台首领 | **封门石将** | 移动城门巨像、石料与青铜甲拼合、门拱背环、巨戟与门板重盾、胸口熔金裂纹 | 风化石灰、青铜、苔藓绿、熔金 | 重甲重步、举盾格挡、战戟横扫、门板砸地；对应现有首领壁垒召唤与裂地重斩 |
| 未归之门 / 百相戏台首领 | **钟台旧将** | 亡灵将军、破斗篷、腐蚀青铜甲、背后悬浮裂钟、长柄战戟、琥珀魂火 | 橄榄绿斗篷、旧青铜、琥珀橙 | 适合扇形音波、锁魂链、钟鸣范围预警；可与封门石将共用骨架路径但保留独立武器和背饰 |
| 最终首领 | **未归守将** | 深渊军阀、黑铁重甲、不对称长角、胸口虚空裂隙、巨型裂空重剑、余烬碎屑 | 黑铁、暗红、熔橙、少量暖金 | 终幕压迫感，慢而重的重剑范围技、裂隙爆裂、召唤亲卫；作为三首领中最高血量与最大轮廓 |

概念图：

- `ancient-dragon.jpg`
- `gate-stone-general.jpg`
- `bell-tower-general.jpg`
- `rift-guardian.jpg`

## 怪物概念

| 游戏内定位 | 概念名称 | 造型关键词 | 建议复用骨架 / 动作 |
| --- | --- | --- | --- |
| 巡夜旧部 | **残灯哨兵** | 瘦削亡灵哨兵、破旧橄榄绿斗篷、锈铁半身甲、长矛、琥珀魂火提灯、腰间铜铃 | 人形骨架，可复用现有持矛待机/行走/突刺；比当前幽灵更具体、近距离也不糊 |
| 封门石像 | **封门石卫** | 两米多高活化石像、玄武岩与青铜纹箍、胸口金色符文、石盾与石棍、苔藓细藤 | 重步人形或石像骨架；待机轻微抖动、举盾、砸击 |
| 未归亲卫 | **裂隙亲卫** | 封闭面甲、黑铁鳞甲、深红与墨绿破罩袍、盔缝橙红眼光、长戟、甲缝金灼痕 | 人形重甲骨架；可复用战士类持戟/挥砍动作 |
| 狼 / 余烬变体 | **余烬猎犬** | 炭黑短毛、瘦长凶猛犬科比例、背脊一排熔光骨刺、腹部余烬、灰烟尾迹 | 直接复用狼骨架与 `Idle / Gallop / Walk / Attack / HitReact / Death`，最快落地 |

概念图：

- `night-watch-sentry.jpg`
- `gate-stone-guard.jpg`
- `rift-guard.jpg`
- `ember-hound.jpg`

## 落地顺序建议

1. **P0：裂隙古龙·烬渊（已完成）**。已替换 `packages/client/public/models/monster_ancientDragon.glb` 与 `monster_dragonYoung.glb`，并同步重做配色/比例；保留现有碰撞半径、技能与 `ANCIENT_DRAGON` 数值不变。生成器待迁入 `renrenmmo-3dview` 素材库后再走双仓校验。
2. **P1：余烬猎犬 + 残灯哨兵 + 裂隙亲卫**。优先复用狼、人形骨架和动作，替换当前普通怪中最常遇到的幽灵/恶魔变体；用少量新模型覆盖多个刷怪点和戏台怪群。
3. **P1：三位副本首领**。先做专属轮廓和材质，再决定是否共用一套人形首领骨架；避免再使用 `mushroomKing`/`slime` 放大当首领。
4. **P2：封门石卫与其余变体重塑**。把当前圆润史莱姆/蘑菇/小恶魔逐步收敛成同一套暗黑奇幻语言。

## 三维制作约束（后续任务）

- 按 `AGENTS.md`：模型源文件、绑定和动作规则最终应写入图鉴项目 `renrenmmo-3dview`，游戏只通过 `tools/models/build-creatures.mjs` 等工具从素材库构建。当前 P0 因为本机缺少该仓库，先以可重复的 `tools/models/build-rift-dragon.mjs` 生成器落在游戏仓库，已明确标记为**待同步素材库**；后续 P1/P2 新建模应先补素材库与图鉴预览，不能继续绕开双仓约定。
- 现有 `build-creatures.mjs` 的怪物模型合计上限为 8 MiB（当前 14 个怪物合计约 7.89 MiB，余量约 114 KiB；两只古龙各 937,896 字节）。继续加内容前需先压缩贴图或几何，例如把平铺 UV 控制在 0–1 内以便走量化压缩。`build-creatures.mjs` 已把 `ancientDragon` / `dragonYoung` 视为生成器产出的已发布资源，完整构建和 `--variants-only` 都会复用清单条目而不再覆盖。
- 每只怪物至少提供 `Idle / Move / Walk / Attack / Hit / Death`（首领加 `Cast`）槽位，动作名可映射到既有片段；上线前重跑 `build-portraits.mjs` 更新头像，检查 `entityAnimation`、`drops` 和真实模型走跑回归。
- 巨龙当前高度约 4.32 米（幼龙约 3.76 米），后续若继续放大体型需先保持逻辑碰撞与受击半径不变，避免影响既有战斗平衡。