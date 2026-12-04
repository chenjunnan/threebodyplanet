# P2.3.5 美术垂直切片实测

实现与待复核项依据 P235 Art Development Pack v2。开发分支从 P2.3.4 合并后的 `c5a9ea4f` 开始。三种标杆机位使用现有可玩科学归档，环境、地形和光学来源随截图保存。

## 参考图核读

| 图 | 实际读取尺寸 | 对照观察 |
| --- | --- | --- |
| 00 联系表 | 900×1050 | 原始峡谷、暖色荒原和第三人称山地的构图索引 |
| 01 暖色荒原 | 2048×1152 | 连续粗糙地表，低位亮边和长阴影，远处低山逐层变淡 |
| 02 层状峡谷 | 1200×1014 | 连续水平暗层、亮崖缘、纵深和冷色谷底 |
| 03 第三人称山地 | 2048×1152 | 中央背影、灰白压力服、深色柔性关节与多层山脊 |
| 04 材质对照板 | 1536×1024 | 六类材质从坡面扩展到薄层、裂纹、氧化斑和霜晶特写 |
| 05 地貌对照板 | 1536×1024 | 成组断壁、崩落岩块、平坦砂砾、裂地与冰缘的近远对照 |
| 06 层状岩 | 498×498 | 薄层之间颜色和厚度不均，边缘多次剥落 |
| 07 断裂玄武岩风格 | 498×498 | 深色断面、棱角和离散孔洞 |
| 08 富铁红褐岩风格 | 498×498 | 红锈和暗底的不规则矿质色斑，局部有浅色颗粒 |
| 09 砂砾 | 498×498 | 细砂基底上不均匀分布粗细砾，远处仍有密度变化 |
| 10 干裂 | 498×498 | 不规则裂缝网络、开裂厚度和缺口彼此不同 |
| 11 冰岩 | 498×498 | 霜晶、裸岩与冰面呈现可辨识的光泽和边缘过渡 |

参考图用于确定材质、轮廓与镜头目标，图中颜色、矿物和星盘均不作为科学数据。

## 实际画面复核

- 原 P2.3.4 机位复现了光照平面感、扫描纹理缺少近景浮雕、远处条纹和分节宇航服。保留基线画面。
- 第一轮接入扫描和压力服后，地面裂纹已受现场直射光和近景法线影响。运行发现背包模块过高遮住头盔，旧山脊机位的坡面层次不足。将外挂模块移低并缩为可辨识的独立部件。用同一归档的连续地形查找真实岭线与断层，重新固定对比坐标。
- 第二轮在真实岭线和峡谷对照。加入地形契约导数法线以缓解块间光照差异，增加有归档来源的间接光，重新安排坡脚砾石与露岩。中档着色从完整地表通用路径拆出，保留近景法线并提早切换到宏观色。

## 专项工程记录

- 地面图集保留十类材质并新增干裂。高档实际采样颜色、法线和 ORM。中档单轴颜色加近景法线，低档仅颜色。岩石使用分档的断面网格与同一世界稳定材质。构建输入、许可证和输出摘要在[资产来源记录](../art/P235_ASSET_PROVENANCE.md)。
- 轮廓、地形坡向及真实天空依赖每个源世界。场景的艺术映射保留参考模式。归档中的冰库存才会启用冰岩样式。
- 需要用户在实际 Game 中复核角色轮廓、走跑步态、握持、近景材质纹样和岭线远景。未进行人工验收评分。

## 性能环境

固定路线使用软件 WebGL2、1280×720 视口、三次，每次按现有基准收集 150 帧。中档硬件缩放 1.5，无自适应分辨率。高档按 1.0 独立记录。历史 P2.3.4 结果 48.2/57.1/64.9 ms，v2 建议中档门限 55/70/85 ms。实体 GPU 的 1080p 目标未测。

| 模式 | 实际渲染尺寸 | P50 / P95 / P99，ms | Draw calls | 结果 |
| --- | --- | --- | ---: | --- |
| P2.3.4 同机同路线 | 中档，1.5 缩放 | 45.4 / 56.5 / 65.0 | 108 | 对照 |
| P2.3.5 中档，仅颜色 | 853×480 | 37.6 / 54.4 / 60.5 | 96 | 在中档门限内 |
| P2.3.5 中档，近景法线 | 853×480 | 42.2 / 54.7 / 58.0 | 105 | 在中档门限内 |
| P2.3.5 高档，完整三轴 PBR | 1280×720 | 328.4 / 707.2 / 779.6 | 134 | 软件渲染成本高 |

被着色器编译检查拒绝的轮次未纳入结果。修复了与 Babylon GLSL 符号重名的问题后，基准同时检查浏览器和着色器错误。中档建立单投影、限定 mip 及近景法线淡出，远处采用连续色调。高档保留完整采样与近距阴影。

脚本统计每轮启动后的 150 帧，保留既有基准的 30 帧预热剔除。P50/P95/P99 的汇总取三个轮次对应统计量的中位数。逐轮帧时、绘制调用、活动三角面、CPU 提交、内存、纹理字节与渲染器信息见 [p235-performance.json](p235-performance.json)。浏览器没有提供有效的 GPU 计时结果。

## 画面证据

| 场景 | 早期基线 | 同机位基线 | 最终实际 Game |
| --- | --- | --- | --- |
| 山地第三人称 | [画面](p235-screenshots/baseline/reference-third-person.png) | [画面](p235-screenshots/matched-baseline/mountain.png) | [画面](p235-screenshots/final/mountain.png) |
| 暖色荒原近景 | [原机位](p235-screenshots/baseline/reference-warm.png) | [画面](p235-screenshots/matched-baseline/wasteland-near.png) | [中档](p235-screenshots/final/wasteland-near.png) · [高档](p235-screenshots/final/wasteland-near-high.png) |
| 暖色荒原中景 |  | [画面](p235-screenshots/matched-baseline/wasteland-mid.png) | [画面](p235-screenshots/final/wasteland-mid.png) |
| 暖色荒原远景 |  | [画面](p235-screenshots/matched-baseline/wasteland-far.png) | [画面](p235-screenshots/final/wasteland-far.png) |
| 峡谷断层 | [画面](p235-screenshots/baseline/reference-strata.png) | [画面](p235-screenshots/matched-baseline/canyon.png) | [画面](p235-screenshots/final/canyon.png) |
| 冰与夜侧 |  |  | [冰岩近景](p235-screenshots/final/ice-near.png) · [冰岩中景](p235-screenshots/final/ice-mid.png) · [夜侧](p235-screenshots/final/night.png) |

[山地迭代画面](p235-screenshots/iteration/mountain.png) · [最终场景、归档来源、相机和画质记录](p235-screenshots/final/contexts.json) · [验收表](P235_VISUAL_ACCEPTANCE.csv)

实际截图来自 `/game/`。WSL2 Chromium 视口为 1280×800，中档内部渲染为 853×533。冰岩与夜侧启用了宇航服灯，画面保留环境归档的低照度。整个荒原镜头组按三个观测距离安排，视锥同时可见其他距离的地表。

角色实拍记录包括 [正面](p235-screenshots/final/motion-front.png)、[侧面](p235-screenshots/final/motion-side.png)、[步行](p235-screenshots/final/motion-walk.png)、[跑步](p235-screenshots/final/motion-run.png)、[第三人称扫描](p235-screenshots/final/motion-scan.png)、[起跳](p235-screenshots/final/motion-jump.png) 与 [空中](p235-screenshots/final/motion-air.png)。[第一人称扫描结束画面](p235-screenshots/final/motion-first-person.png)可检查头部遮挡，尚缺一张清晰的进行中握持帧。[动作上下文](p235-screenshots/final/motion-contexts.json)

## 工程验证

- Python 全套 350 项通过。最终构建的 16 项重点用例在并行截图期间有 15 项通过、1 项 P1.2 等待超时。单独复跑该光学像素用例通过。
- Node 12 份测试文件通过，包含混合精度地形边界。Ruff、Python 字节编译和 Vite/TypeScript 构建通过。
- Khronos glTF Validator 检查 171 个 GLB，错误数为零。9 张 KTX2 图集通过 Khronos `ktx validate`。Wheel 内全部 58 个清单条目逐文件核对 SHA-256。
- 未把编译错误导致的空画面视为有效性能结果，未用软件 WebGL2 推断实体 GPU 1080p 性能。

## 尚未通过的美术项

真实地形的山脊、峡谷纵深仍比参考图平缓。局部斜坡和冰岩仍有可辨识的层带与重复，佩戴设备的动作及逐脚接触还需要实际游玩复核。六类材质独立逐项的三距离、双光照对照尚未齐备。连续运动、浮动原点及地形分区兼容性有程序回归覆盖，跨原点的逐材质像素验收仍待完成。工程结果保留在 Draft PR 中，用户验收状态保持待确认。

## 宇航员双腿与动画修复

实际 Game 跟踪显示，步行状态下动画帧停在 0，起跳片段定格时将相对旋转直接写入了关节，导致两条腿翻入躯干。正式模型的双腿网格完整。现在由玩家帧时间推进动画，并将动作相对于待机的旋转叠加到当前骨骼姿态。在 `my-world-2-3` 实跑查看了左右脚交替、起跳、下落和落地。Chromium 回归检查两脚相对髋部的位置及步行时的前后交替。[修复后的空中截图](p235-screenshots/final/motion-jump-fixed.png)

## 扫描与腕部终端动作修复

走跑时双臂的前后摆动已在实际 Game 中测得。扫描和终端片段的肩肘旋转方向有误，导致右手扫描仪和左腕终端被拉到相机身后。修正三档 GLB 的动作关键帧，并调整站姿和步态的手臂间距。新增 Chromium 回归覆盖走路双手交替、扫描仪挂点、腕部伸到身前和第一人称前臂启用，保留双腿起落回归。

## 地形接触、岩石与手部复测

在归档 `my-world-2-3` 纬度 −0.3741°、经度 0° 处，旧版根据连续球面高度计算角色脚下位置，渲染使用经过不同密度分块与边界拼接的三角面。零经线一侧缺少近距细分，粗网格的边界弦把邻接细网格拉离真实地表。旧版同机位的渲染面比角色用于落脚的高度低 21.29 m。现在地形接触直接取当前渲染三角面，近距细分跨越分块边界，多级地块准备完成后整组切换。归档海拔数值继续由原高度函数提供。

用 Chromium 读取当前启用的 WebGL 网格并逐三角形独立求交。指定地点周围 21 个样点的最大地表接触高度差小于 0.2 mm，中、高画质结果一致。这个数值衡量碰撞与画面的一致性。细分地表本身仍近似连续高度函数。

中、高档岩石走不透明深度渲染。岩石地面定位及角色接触使用已加载模型的三角形。中档归档场景中的一块岩石挡住了普通步行，实际模型落脚面比周围约高 1.01 m，使用 Game 运动代码起跳并在空中松开方向后可落在岩顶。地面颜色与扫描材质在近远两种世界尺度间连续过渡。高档保留三轴 PBR，手电单独校正衰减与强度。在各档模型的已授权动画上调整指节，保留手腕、装备挂点及走跑、跳跃和扫描动画。

[修复前中画质](p235-screenshots/terrain-contact/before-medium.png) · [修复后中画质](p235-screenshots/terrain-contact/after-medium.png) · [高画质手电](p235-screenshots/terrain-contact/high-lamp.png) · [正式宇航服手部近景](p235-screenshots/terrain-contact/gloves.png)

同一荒原归档和时刻的 [近景](p235-screenshots/terrain-contact/wasteland-near.png)、[中景](p235-screenshots/terrain-contact/wasteland-mid.png) 与 [远景](p235-screenshots/terrain-contact/wasteland-far.png) 使用实际 Game 渲染。[机位与归档记录](p235-screenshots/terrain-contact/contexts.json)

[地面采样与落岩记录](p235-screenshots/terrain-contact/contact-check.json) · [三轮性能原始记录](p235-screenshots/terrain-contact/performance.json)

隔离运行 SwiftShader WebGL2 固定路线三轮，每轮 150 帧。中画质实际分辨率 853×480，绘制调用 120，地形三角面 64,832。三轮的 P50/P95/P99 中位数为 59.1/75.2/85.6 ms，高于 55/70/85 ms 建议值。三轮结果存在明显波动，尚未取得可用的 GPU 计时或实体 GPU 性能结果。

## 岩石轮廓与落脚

巨岩按世界和地块种子混合尖脊、圆顶、楔形斜顶与少量扁岩台。起伏区增加倾斜层岩。地块间的岩形选择独立于原摆放坐标，共有的岩石切换画质后保留相同轮廓类型。三档模型均使用各自的场景网格提供碰撞和落脚面。

在 `my-world-2-3` 的中画质 Game 中，用正式移动逻辑和场景模型验证了三种巨岩都会阻挡地面步行，随后可起跳并在松开方向键后站稳一秒。三个落脚点比底部地面分别高约 0.49、0.77 和 0.69 m。[圆顶](p235-screenshots/rock-variety/p235-variety-boulder-rounded.png) · [楔形斜顶](p235-screenshots/rock-variety/p235-variety-boulder-iron.png) · [尖脊](p235-screenshots/rock-variety/p235-variety-boulder-scarp.png) · [落脚记录](p235-screenshots/rock-variety/standing.json)
