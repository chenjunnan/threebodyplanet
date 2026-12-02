# P2.3.2 与 P2.3.3 主线审查

基线为 `741cc262`（PR #47）。本地 `runs/` 的八个 M5A 完成运行中，现有 Game 列表只返回 `my-world-2-3`。其余运行缺少同名 M7.2/M7.3 归档，旧 C0/C1 结果不能作为游戏环境。相同 candidate ID 在多个运行重复出现，目录和玩家存档必须继续区分 run ID。列表过滤条件没有覆盖完整性及共同时间范围，读取坏 JSON 也能中断整个列表。

世界集由 `worldsets.py` 生成严格 S0 校验的候选；`LocalRunController` 单线程执行、在归档段边界处理暂停与恢复，并在物理终止后调度 `derive_run_science`。集成环境配置从生成器先验导出。旧生成器缺少大气先验，采样过疏也阻止后处理。现有运行中的世界身份以归档哈希为准。

Surface 表单 POST 到 `planet-scenarios`，使用表单参数。Game GET 场景从集成环境解析配置，以同一 Python 高度模型建立地形契约。Game 的天气及 P1.2 光学按坐标和归档秒数读取，任务存档与 M5A 初态、集成环境及游戏内容身份绑定。详见[参数消费矩阵](../integration/WORLD_PARAMETER_MATRIX.md)。

P2.3.1 的中画质使用 StandardMaterial 加图集片段插件，近处最多采样三张图，片段计算仍含球面投影和噪声。岩石使用薄实例和异步 GLB 缓存。主线既有同路线中档软件 WebGL2 P50/P95/P99 为 187.9/216.4/225.6 ms。本轮用相同基准和独立开关拆分渲染成本。[P2.3.1 实测](P231_ART_REPORT.md)

五张图的观察及现有画面差异见[逐图分析](../art/REFERENCE_IMAGE_ANALYSIS.md)。
