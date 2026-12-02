# P2.3.1 环境美术、设备与资产交付报告

基线为 `main` 的 `c598eba2`。原版已有 Cube-Sphere、P1.2 光学、P2.3 任务和基本程序设备。本次把局部设备改为可替换的离线 GLB，同时引入地表 PBR 图集、近区岩石、背景雾、可选高档阴影和工坊。游戏继续读取原科学归档，P2.3 存档、坐标、任务条件和奖励沿用原契约。Python 修改限于发布资产和游戏页面 WebAssembly CSP。

## 交付规模

| 资源 | 数量和主要范围 |
| --- | --- |
| 清单 | 57 项与稳定资产 ID |
| 设备模型 | 10 便携装备、10 地表设备、8 设施 |
| 岩石模型 | 28 种岩石、岩柱、层理、角砾、冰和结晶 |
| 运行模型 | 168 个 GLB，覆盖高、中、低三档 |
| 图集 | 10 项材质，9 张不同等级的 UASTC/Basis KTX2、3 张回退 PNG |
| 生产艺术目录 | 20.06 MiB，运行按档位和近区加载 |

高、中、低档扫描仪分别为 3,756、1,532、272 三角面，三档均有工业结构、挂点和动作。工坊展示能源站、维修设施和避难所。正常游戏使用章节点位，设施演示使用独立布景。场景源码与输出均可直接验证。

## 真实游戏和工坊截图

30 张实际图像由 Chromium WebGL2 从 `/game/` 和同一渲染器的 `/game/?mode=art-preview` 采集。归档游戏使用已有的环境数据和星盘，工坊布景用于展示实际可加载的模型、材质和场景组合。

| 观察项 | 归档游戏 | 资产工坊 |
| --- | --- | --- |
| 地表与远景 | [三恒星荒原](p231-screenshots/triple-wasteland.png)、[山地及大气透视](p231-screenshots/p2-mountains.png)、[海岸](p231-screenshots/p2-shore.png) | [层状峡谷试景](p231-screenshots/scene-canyon.png)、[碎石近景](p231-screenshots/gravel.png)、[岩石材质](p231-screenshots/rock.png)、[沙质材质](p231-screenshots/sand.png)、[冻土材质](p231-screenshots/ice.png) |
| 天空与天气 | [低恒星高度](p231-screenshots/p2-low-angle.png)、[极端吸收大气](p231-screenshots/p12-no2-day.png)、[夜侧](p231-screenshots/p2-night.png)、[恶劣天气](p231-screenshots/p2-weather.png) | [夜侧信标照明](p231-screenshots/night-device.png) |
| 工业设备和建筑 | [任务信标与扫描进度](p231-screenshots/live-scan.png) | [地质探测站](p231-screenshots/geology.png)、[三星观测台](p231-screenshots/observatory.png)、[废弃探测器](p231-screenshots/probe.png)、[能源补给站](p231-screenshots/energy-station.png)、[避难所](p231-screenshots/shelter.png)、[营地布景](p231-screenshots/scene-camp.png) |
| 角色与装备 | [携带扫描仪步行](p231-screenshots/carry-scanner.png) | [扫描仪机械结构](p231-screenshots/scanner-close.png)、[生命维持背包](p231-screenshots/life-support.png)、[腕部终端](p231-screenshots/wrist.png) |
| 固定场景前后对比 | [主线基线](p231-screenshots/before.png)、[P2.3.1 中档](p231-screenshots/after.png) | |

固定场景对比使用同一三恒星起点和初始视角。新版地表增加岩面细节、粗糙度变化与近区装饰，信标和扫描仪由带活动部件的 GLB 显示。首章也可对照主线的[着陆](p23-screenshots/p23-landing.png)和[矿物扫描](p23-screenshots/p23-mineral-scan.png)，以及新版的[着陆](p231-screenshots/p23-landing.png)、[矿物扫描](p231-screenshots/p23-mineral-scan.png)、[夜侧观测记录](p231-screenshots/p23-sky-report.png)和[章节结算](p231-screenshots/p23-chapter-complete.png)。峡谷和营地布局来自工坊试景。归档中的山体、海岸形状及任务路线沿用科学场景和 P2.3 配置。

## 性能对比

相同三恒星夹具、1280×720、默认中档、起点与初始镜头一致。暂停在归档 `t=0`，从原点向北行走约 4.1 m，并在进入后 150 帧时抓取统计。使用同一台 i9-13900H WSL2 主机与 Chromium 软件 WebGL2。对照组在改动前运行过三轮，另对基线只增加 P99 计数器用于完整帧时对照。比较使用每组三轮的中位数。

```bash
PYTHONPATH=src:tests python tools/art/benchmark.py --runs 3 --screenshot /tmp/p231-game.png
```

| 指标 | 主线基线 | P2.3.1 |
| --- | ---: | ---: |
| 帧时 P50 / P95 / P99（ms） | 69.6 / 85.5 / 106.9 | 187.9 / 216.4 / 225.6 |
| 主线程 P50 / P95（ms） | 1.6 / 5.1 | 2.5 / 7.0 |
| 进场就绪（ms） | 573.3 | 883.8 |
| 地形块构建 P95（ms） | 3.9 | 5.1 |
| Draw Calls | 83 | 108 |
| 活跃网格 / 三角形 | 83 / 31,344 | 111 / 39,816 |
| 材质数 / Shader 编译数 | 15 / 6 | 51 / 12 |
| JS 堆（MiB，Chromium V8） | 22.03 | 31.57 |
| 同源传输（MiB） | 2.26 | 6.81 |
| 光学请求 | 2 | 2 |
| GPU 计时 | 驱动未返回 | 驱动未返回 |

三轮帧时 P50/P95/P99（ms）依次为基线 `67.8/74.2/78.7`、`69.6/97.8/114.0`、`69.7/85.5/106.9`，新版 `187.9/244.3/251.2`、`185.6/210.4/222.8`、`188.1/216.4/225.6`。新版中档在软件 WebGL2 上明显变慢，帧时 P50 约为基线的 2.7 倍。主线程统计只覆盖游戏更新区间，无法从这组数字隔离材质着色、驱动提交和 GPU 的各自开销。

新版固定路线使用 50 个岩石实例、约 2.20 MiB 的中档图集文件和约 0.47 MiB 的 9 个缓存模型。GLB 单项异步加载耗时的合计中位数为 6,239 ms，合计值包含并行工作。离开场景会释放模型租约和实例。工坊切换用例检查有限缓存，长时间游戏会话的独显显存峰值尚待实测。

中档主轴着色保留局部纹理和物理光色，高档完整 PBR 采用三轴混合。岩石为批量实例，设备只在近区加载。中档 1024 图集解码为 RGBA 时三张图的含 mip 上界约 16 MiB。高档的同类上界约 64 MiB，支持 BC7 或 ASTC 的 GPU 可使用更小压缩格式。纹理字节和 GLB 字节是文件传输或缓存数据，真实 GPU 占用取决于解码器和驱动。

## 测试

```bash
python tools/art/build_assets.py --profile development
python tools/art/build_assets.py --profile production
python tools/art/validate_assets.py
(cd game && npm ci && npm test && npm run build)
pytest -q
ruff check .
python -m compileall -q src tests
```

Python 用例分组执行，共 327 项通过。其中非浏览器 316 项，科学控制台与集成天气浏览器 6 项，首章 1 项，P1.2、P2.1/P2.2 与 P2.3.1 浏览器 4 项。单进程全量运行触及本地执行时限，以上结果来自完成的分组重跑。Node 10 项通过，TypeScript 严格检查、Vite 生产构建、Ruff 和 Python 字节码编译通过。

Khronos glTF Validator 在开发档和生产档各检查 168 个 GLB，错误均为零。生产档 9 个 KTX2 通过 `ktx validate`。Python wheel 包含 GLB、图集、回退 PNG、清单和本地解码 WASM。P2.3.1 浏览器用例检查工坊 LOD 和资源释放、设备关键帧和装备挂点、归档来源哈希、KTX2 加载、区域卸载及缺件回退。

首章 Chromium 实走覆盖约 76、150、520、416 和 787 m 的五段路线，包含扫描、章节结算、远区卸载、重载恢复以及无效和有效存档的导入。软件 WebGL2 运行时序下，单段移动测试的等待上限从 20 s 调到 42 s。任务和到达判定沿用原条件。

## 限制和 P2.4

- 这批岩石、贴图和设备为原创程序化首版。峡谷试景展示岩层和设备尺度。归档真实地貌仍受原场景的宏观分辨率与高度分布约束。后续可增加手工雕刻、图集分区磨损、设施细部与经校准的天气艺术测试。
- 收到的附件只有文字，没有三张参考图。当前用文字规定的硬科幻方向验收，逐图匹配仍需参考图复核。
- 设备使用共享配色的 PBR 材质、结构细节和状态着色。独立烘焙的设备纹理与更完整的损伤几何是后续资产制作项。高档三轴地表和运行可选 HDR 提高成本。硬件 1080p/60 FPS 需要独立显卡实机验收。
- P2.4 可复用设备状态、氧气储存模块、能源站、避难所和九个角色挂点接入独立的生存规则。本阶段的供电、能源与磨损为视觉接口。

[实现规格](../P231_ART_IMPLEMENTATION_SPEC.md) · [美术方向](../art/ART_DIRECTION.md) · [构建方式](../art/ASSET_PIPELINE.md)
