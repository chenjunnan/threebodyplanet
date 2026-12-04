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
