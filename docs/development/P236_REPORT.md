# P2.3.6 科学地貌、环境美术与飞行验收记录

开发基线为 P2.3.5 合并后的 `main`（`5785ebc5`）。科学 Web 与 Game 共用世界目录、验证归档和新旧地貌契约。源码、真空与有大气归档、飞行及画面作为分阶段交付，用户美术确认仍待完成。

## 八世界科学结果

八个三恒星固态测试世界都运行真实的 M5A 积分和 72 小时集成环境计算，均通过 Game 准入。入口、覆盖、三类来源哈希、解析输入和目标核验均已记录。

| 世界 | 覆盖期空间时间均温 | 目标核验 |
| --- | ---: | --- |
| T01 高温强潮汐 | 400.2 K | 潮汐 RMS 为 S03 的约 11.1 倍 |
| T02 极寒冰封 | 169.1 K | 冰占凝结库存的比例约为 100% |
| T03 常温海洋 | 289.6 K | 液态占优，海面几何约覆盖 68.3%，有露出地面 |
| T04 冷热循环 | 336.7 K | 同一地点的最大 P95−P05 约 104.4 K |
| S01 水星类 | 398.4 K | 实际归档气压为零，初始表层冰库存为零 |
| S02 金星类 | 388.4 K | CO₂ 和压力达到目标，温度低于 400 K |
| S03 地球类 | 276.1 K | 水陆同时存在且均温在建议范围 |
| S04 火星类 | 215.7 K | CO₂ 约 95%，平均气压约 602 Pa |

[实算列表与准入](p236-evidence/world-results.csv) · [解析参数与实算诊断](p236-evidence/worlds.json) · [最终候选编号](p236-evidence/selection.json) · [八个可移植归档](p236-evidence/p236-verified-worlds.tar.gz)

归档 SHA-256 为 `b10b30db3b784eae78346b9b0d43f2fb953b656433dce2646af42f3edfbd4ebb`。已解包到独立目录，并为八个世界逐个重新验证准入与所有三类哈希。将该压缩包解压到新目录，使用现有科学控制台的归档根目录参数指向它即可进入。72 小时窗口只支持本表的覆盖期判断。S02 在既定候选预算内保留最高温、已通过准入的候选。该浓大气案例仍受简化光学和环境模型约束。

## Game 实机证据

八个归档都在真实 Chromium Game 中执行起飞、悬停、升高、行星视图、三恒星视图及返回地表。[截图目录与逐帧机位](p236-evidence/game/contexts.json) · [验收矩阵](p236-evidence/visual-acceptance.csv)

- 有大气的 S03 完成同步参考辅助、三恒星视图、返回着陆。[原始连续录屏](p236-evidence/flight/S03-continuous-flight.webm) · [机位](p236-evidence/flight/S03-contexts.json)
- 真空 S01 的有效同步参考超出本地允许的观察高度，进入替代观察高度并返回着陆。[原始连续录屏](p236-evidence/flight/S01-continuous-flight.webm) · [机位](p236-evidence/flight/S01-contexts.json)
- P2.3.5 合并基线拍摄于同一台机器，使用原归档的 [山地](p236-evidence/baseline/mountain.png)、[峡谷](p236-evidence/baseline/canyon.png) 和 [荒原近景](p236-evidence/baseline/wasteland-near.png)。P2.3.6 的新世界画面单独归档。[T01 地表](p236-evidence/game/T01-start.png) · [T03 行星视图](p236-evidence/game/T03-planet.png) · [S04 断层](p236-evidence/landforms/S04-faults.png)

## 待验收与实现范围

八世界目标按 72 小时实际归档评估，S02 未达到温度目标。六类材质各三距离双光照的专项矩阵尚未齐全。当前远景仍可见部分规则纹理和海岸采样简化，强断裂场景与参考图的近中远层次仍需实机美术验收。地表至球体使用带迟滞的视图过渡，高空环境采用简化显示。全球归档云层、角色足部 IK、完整按键重绑和实体 GPU 1080p 测试仍待完成。

两段连续录屏显示了实际玩家状态及归档时刻。部分图来自分阶段渲染复核，矩阵中的画面可读性问题仍保留。系统视图绘制真实采样位置的插值，显示标记为可读性放大。辅助飞行的参考位置不作为长期轨道稳定性判断。

## 工程回归

首轮全量 pytest 收集 355 项，其余 353 项通过。跨立方球面边界的用例发现活动地块超出预算，随后增加边界处的分辨率环预算并复测；另一项 P1.2 浏览器用例在并行捕获期间超时。上述两个用例在最终静态构建上隔离复跑通过，包括 P1 档案进入及恢复和三恒星光学昼夜像素检查。Node 13 份测试、离线 npm 安装、TypeScript/Vite 构建、Ruff（排除未纳入仓库的资料包参考脚本）和 Python 字节编译通过。

Khronos 验证 171 个 GLB 与九个 KTX2 图集。Wheel 中 58 个清单条目的 183 个文件逐个核对字节 SHA-256；解包后阻断外部浏览器请求，实际 Game 从恢复的归档成功加载正式宇航服和 Basis 地表。地形接触沿用渲染三角面，科学 Surface、Game 和 Python 的极区、接缝、断层及局部形态黄金点已比对。

| 归档 | 实机地表 | 低空 | 高空 | 行星尺度 | 系统 | 返回 |
| --- | --- | --- | --- | --- | --- | --- |
| T01 | [地表](p236-evidence/game/T01-start.png) | [低空](p236-evidence/game/T01-hover.png) | [高空](p236-evidence/game/T01-high.png) | [行星](p236-evidence/game/T01-planet.png) | [三恒星](p236-evidence/game/T01-system.png) | [着陆](p236-evidence/game/T01-landing.png) |
| T02 | [地表](p236-evidence/game/T02-start.png) | [低空](p236-evidence/game/T02-hover.png) | [高空](p236-evidence/game/T02-high.png) | [行星](p236-evidence/game/T02-planet.png) | [三恒星](p236-evidence/game/T02-system.png) | [着陆](p236-evidence/game/T02-landing.png) |
| T03 | [地表](p236-evidence/game/T03-start.png) | [低空](p236-evidence/game/T03-hover.png) | [高空](p236-evidence/game/T03-high.png) | [行星](p236-evidence/game/T03-planet.png) | [三恒星](p236-evidence/game/T03-system.png) | [着陆](p236-evidence/game/T03-landing.png) |
| T04 | [地表](p236-evidence/game/T04-start.png) | [低空](p236-evidence/game/T04-hover.png) | [高空](p236-evidence/game/T04-high.png) | [行星](p236-evidence/game/T04-planet.png) | [三恒星](p236-evidence/game/T04-system.png) | [着陆](p236-evidence/game/T04-landing.png) |
| S01 | [地表](p236-evidence/game/S01-start.png) | [低空](p236-evidence/game/S01-hover.png) | [高空](p236-evidence/game/S01-high.png) | [行星](p236-evidence/game/S01-planet.png) | [三恒星](p236-evidence/game/S01-system.png) | [着陆](p236-evidence/game/S01-landing.png) |
| S02 | [地表](p236-evidence/game/S02-start.png) | [低空](p236-evidence/game/S02-hover.png) | [高空](p236-evidence/game/S02-high.png) | [行星](p236-evidence/game/S02-planet.png) | [三恒星](p236-evidence/game/S02-system.png) | [着陆](p236-evidence/game/S02-landing.png) |
| S03 | [地表](p236-evidence/game/S03-start.png) | [低空](p236-evidence/game/S03-hover.png) | [高空](p236-evidence/game/S03-high.png) | [行星](p236-evidence/game/S03-planet.png) | [三恒星](p236-evidence/game/S03-system.png) | [着陆](p236-evidence/game/S03-landing.png) |
| S04 | [地表](p236-evidence/game/S04-start.png) | [低空](p236-evidence/game/S04-hover.png) | [高空](p236-evidence/game/S04-high.png) | [行星](p236-evidence/game/S04-planet.png) | [三恒星](p236-evidence/game/S04-system.png) | [着陆](p236-evidence/game/S04-landing.png) |

## 性能

固定路线使用 1280×720 视口、SwiftShader WebGL2。中档内部 853×480，固定缩放 1.5。基线和最终中档分别执行三轮各 150 帧。高、低档各一轮，为启用最终着色器分支隔离前的样本。

| 模式 | P50 / P95 / P99，ms | 轮次 |
| --- | --- | ---: |
| main 中档 | 58.1 / 67.9 / 71.6 | 3 |
| P2.3.6 分支隔离前中档 | 64.7 / 77 / 84 | 3 |
| P2.3.6 最终中档 | 60.9 / 71.4 / 76.9 | 3 |
| 低档采样 | 37.6 / 46 / 78 | 1 |
| 高档采样 | 467.4 / 646.9 / 656.4 | 1 |

最终中档未达到全部 55 / 70 / 85 ms 建议门限。变动包括分块预算、分桶碰撞和 v3 独有纹理分支，绘制调用与软件帧时仍随场景变化。浏览器没有提供可用的 GPU 计时，实体 GPU 验收仍待完成。

[固定路线原始统计](p236-evidence/performance.json) · [各飞行画面遥测](p236-evidence/game/contexts.json)
