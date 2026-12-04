# P2.3.6-bis / ter 验收记录

八个原世界均重新通过 Game 准入，采集 88 张实际 Game 画面。逐帧上下文包括 World、Revision、Run、初态、地貌、环境哈希、科学时刻、坐标、画质、渲染分辨率、相机参数及渲染计数。八世界截图使用测试镜头设定高度。T03 和 S01 的另外两段录屏使用正常操作完成连续起飞、第一和第三人称切换、轨道观察、锁星、系统观察与返回。

| 世界 | 修订或来源 | 科学目标 |
| --- | --- | --- |
| T01 | 地貌 v4，复用原环境结果 | 400.18 K，潮汐指标达目标 |
| T02 | 原归档 | 169.07 K，冰库存达目标 |
| T03 | 原归档 | 289.59 K，海洋覆盖及液态比例达目标 |
| T04 | 原归档 | 336.69 K，局部昼夜温差达目标 |
| S01 | 原归档 | 表面压力为零 |
| S02 | 低反照率环境与地貌 v4 | 406.67 K，约 9.23 MPa，CO₂ 达目标 |
| S03 | 原归档 | 276.07 K，同时具有海洋和陆地 |
| S04 | 原归档 | 215.74 K，约 602 Pa，CO₂ 达目标 |

原 S02 的 388.43 K 记录继续保留在上一版验收档案，表中的新修订值来自独立环境计算。归档恢复需先展开 [P2.3.6 主线归档](p236-evidence/p236-verified-worlds.tar.gz) 到 runs，再展开[新增修订](p236-bis-ter-science/revised-worlds.tar.gz)。

真实截图通过 WebGL 错误码和浏览器异常检查。标杆机位用于人工审核画面质量。轨道档目前仍有可见切换，天体系统轨迹线、全球云表现、完整高低档独立调节和实体 GPU 长航时验收仍需继续。P2.4 未启动。Draft PR 等待用户验收。

## 实机标杆机位

| 标记 | 世界 | 画面 |
| --- | --- | --- |
| V01 | T01 v4 | [断层侧坡与尖石](p236-bis-ter-screenshots/cliffs/V01-T01.jpg) |
| V02 | T01 v4 | [岩塔组合](p236-bis-ter-screenshots/stone-forest/V02-T01.jpg) |
| V03 | T01 v4 | [山脊](p236-bis-ter-screenshots/cliffs/V03-T01.jpg) |
| V04 | T04 | [第三人称岩石荒原](p236-bis-ter-screenshots/astronaut/V04-T04.jpg) |
| V05 | T03 | [海岸高空](p236-bis-ter-screenshots/materials/V05-T03.jpg) |
| V06 | T03 | [同步参考](p236-bis-ter-screenshots/planet-rendering/V06-T03.jpg) |

[高画质机位与测量值](p236-bis-ter-screenshots/landmarks.json) · [T03 连续录屏](p236-bis-ter-screenshots/flight/T03-continuous.webm) · [S01 连续录屏](p236-bis-ter-screenshots/flight/S01-continuous.webm)
