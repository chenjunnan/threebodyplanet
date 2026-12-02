# P2.1 + P2.2 集成报告

基线为 `main` 上的 `a0438398`，即合并 P1.2 的提交。保留 M5A、M7.2、M7.3 和 P1.2 的
科学模型、API、来源哈希与归档字节。验收世界由测试生成短时 IAS15 四体归档和集成环境归档。
已完成模拟的世界可直接选择进入。

## 交付变化

| 阶段 | 主线审查 | P2 实现 |
| --- | --- | --- |
| P2.1-a | 浮动原点重建固定 9×9 地块 | 按距离选 LOD，球面地块缓存，分批生成和退役，玩家近区进一步细分 |
| P2.1-b | 基础材质、单色清屏、已有 P1.2 三星光学 | 坡度与高程着色、持久材质、水面和冰高光、熔融裂纹、软阴影代理、天气粒子及三档画质 |
| P2.2-a | 胶囊占位角色，基础移动和镜头 | 骨骼宇航服、七种混合姿态、速度与坡度约束、重力、台阶、障碍检测和平滑相机 |
| P2.2-b | 已有地图、归档时间轴和来源绑定存档 | 信标高亮、扫描、临时标记、夜间照明、HUD 显隐、旧档兼容和真实浏览器回归 |

实现集中在 `game/src/`。`terrain-manager.ts`、`physics.ts` 和 `terrain-appearance.ts` 负责地表。
`optics-visual.ts`、`sky-presentation.ts`、`shadow-proxies.ts` 和 `weather-visual.ts` 负责光照和天气。
`astronaut.ts`、`player-motion.ts`、`player-pose.ts`、`camera-arm.ts` 和 `third-person-camera.ts`
负责角色与镜头。`exploration.ts` 和 `save.ts` 负责局部探索和存档。`performance-monitor.ts` 负责
浏览器计数。科学请求继续走现有 TS 适配层。CI 验收包含 P2 Chromium 流程，Vite 产物随 Python 包发布。

## 测试矩阵

| 测试 | 覆盖 |
| --- | --- |
| Node | 状态切换、姿态混合、高低重力、坡度、台阶、障碍、镜头避碰、LOD 共边与玩家细分、浮动原点、光照输入及旧档 |
| Chromium WebGL2 归档流程 | 启动、移动、奔跑、跳跃、落地、信标、切换和调整相机、照明、画质、跨地形传送和移动、时间轴、雨雪归档输入、存档恢复 |
| Chromium P1.2 | 三个星盘和观测天空像素、吸收大气、夜侧、来源契约 |
| Python 全量 | 历史科学回归、归档与 API、浏览器验收 |
| 发布 | TS 严格检查、Vite 生产构建、Python 编译、Ruff 和 wheel 游戏资产检查 |

全量 Python 收集并通过 323 项。Node 的 4 个测试文件、严格类型检查、Vite 构建、Ruff 和
`compileall` 均通过。wheel 验证包含 46 个游戏资源，也包含 P1.2 的光学数据文件。
Chromium 探索回归模拟可用的 GPU 计时查询接口，检查客户端启动及读取计时的路径。
下方性能表和截图测试使用浏览器的实际计时能力。

截图可以复现。以下命令会启动临时科学服务，创建验收归档并保存 Chromium 的实际游戏画面。

```bash
cd game && npm ci && npm test && npm run build && cd ..
python -m playwright install chromium
THREEBODY_P2_SCREENSHOT_DIR=/tmp/p2-screens pytest -q -s tests/test_p2_gameplay.py
pytest -q
ruff check .
python -m compileall -q src tests
```

## 实际游戏截图

画面为 1280×800 Chromium 输出。通过游戏内 `H` 隐藏面板，夜侧使用 `F` 开启宇航服灯。

| 场景 | 截图 |
| --- | --- |
| 三星白昼、宇航服与三向阴影 | [白昼](p2-screenshots/p2-three-stars.png) |
| 低空恒星与晨昏渐变 | [低空恒星](p2-screenshots/p2-low-angle.png) |
| 夜侧、信标和局部照明 | [夜侧](p2-screenshots/p2-night.png) |
| 山地高程区第三人称 | [山地](p2-screenshots/p2-mountains.png) |
| 水域和水面方向高光 | [水面](p2-screenshots/p2-shore.png) |
| 降雪或降雨时的归档地点 | [天气](p2-screenshots/p2-weather.png) |

## 性能复现

使用同一主机的 i9-13900H、Linux/WSL2、Chromium 软件 WebGL2、1280×800 视口运行旧有归档
验收。脚本从打开 `/game/` 到完成移动和传送流程，输出 `P1_BROWSER_METRICS`。
P2 的近区几何、骨骼、性能采样和视觉效果均启用。主线中档 UI 的分辨率选项在启动时未应用，
所以原始主线使用完整分辨率。当前默认中档为 67% 分辨率。可用下列命令另外运行 P2 高档的
完整分辨率对照。

```bash
pytest -q -s tests/test_m72_m73_integrated.py::test_p1_chromium_enters_archived_world_moves_and_restores
THREEBODY_GAME_FULL_RESOLUTION=1 pytest -q -s \
  tests/test_m72_m73_integrated.py::test_p1_chromium_enters_archived_world_moves_and_restores
```

| 同场景指标 | `main` 默认 | P2 中档默认 | P2 高档完整分辨率 |
| --- | ---: | ---: | ---: |
| 帧时 P50 / P95 (ms) | 52.3 / 86.5 | 52.7 / 70.5 | 149.9 / 201.1 |
| 角色重定位 P95 (ms) | 50.6 | 1.0 | 1.0 |
| 可进入状态 (ms，自导航起) | 820.6 | 710.4 | 746.6 |
| JS 侧帧工作 P50 / P95 (ms) | — | 1.2 / 4.6 | 1.8 / 7.3 |
| 地块生成批次 P95 (ms) | — | 4.4 | 5.5 |
| 活跃网格 / 绘制次数 | — | 31 / 31 | 31 / 31 |
| 活跃三角形 | — | 11,906 | 23,938 |
| 缓存地块 | — | 180 | 180 |
| 材质数 / 编译事件 | — | 15 / 5 | 15 / 8 |
| 环境与光学请求次数 | — | 6 | 7 |
| JS 堆估算 (MiB) | 22.03 | 19.55 | 19.55 |
| 本地资源传输 (MiB) | 2.25 | 2.34 | 2.36 |

表中为每种配置的一次测试。中档降低了重定位成本和帧时尾部，高档在相同分辨率的软件渲染
下帧时高于主线。高档启用更多地形三角形、法线与细节效果，需要在独立显卡上继续测量。
活跃网格、draw calls、三角形和堆为脚本结束附近一次快照。首次可进入包含归档 I/O 和地形预热。
P2 截图流程包含多次画质切换，其采样 P50 / P95 为 71.4 / 180.5 ms，JS 侧为 1.6 / 7.3 ms。

## 限制及 P2.3 建议

- 渲染观感取决于归档场景。山岭和海岸由原地形函数生成，水面高光、云层、雾、降水粒子、
  方向阴影代理和灯光为视觉表现。当前无远景实时投影、波浪碰撞或游泳机制。
- 贴地碰撞由连续高度采样。远地块的裙边与离散轮廓在强烈地形变化或急速勘察时仍可能可见。
  高倍勘察的碰撞使用有上限的采样预算。常规步行和跑步使用细粒度检测。
- 雨雪回归由归档中可见降水的场景驱动。当前截图覆盖一次降水时段。风和雾沿用归档参数，
  未收集每种天气组合的截图。
- 1080p 独立显卡的 60 FPS 和中低画质 30 FPS 是后续硬件验收目标。软件 WebGL2 没有 GPU 计时查询，
  帧时包含软件光栅化、浏览器调度与着色器冷启波动。Vite 仍报告 Babylon 主包超过 500 kB。
- P2.3 可增加少量有目标的归档探索路线，并为发现日志、固定信标 ID 与持久化扫描结果设计新存档字段。
  可继续使用现有地理交互接口和来源哈希。

[实现规格](../P2_GAMEPLAY_IMPLEMENTATION_SPEC.md) · [操作说明](../../README.md#p2-地表探索)
