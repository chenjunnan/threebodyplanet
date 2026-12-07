# P2.3.8 实施规格与版本边界

基线为 PR #53 合并提交 `0f142e15443ba7f65742cae629b27496cd894b97`。本分支是 P2.3.8 的部分交付。六个独立候选已经生成和归档 M5A 力学与 integrated_environment_v1 环境基准；新目标的生产准入独立记录。原八世界使用原归档、地貌、存档及光学 v3。

- `integrated_environment_v2` 为有限体积闭合库存求解内核。它接收外部逐层强迫和带来源的反应或相变边界。当前世界存档仍为 v1，缺少资料的反应和凝结不可用。
- 正式观察的 `GET /api/v1/environment/{run}/spectrum` 读取归档来源，输出分层可见光谱、相态候选、液态水库存和物性参考。化学生产状态单独返回。Game 保留 v3 默认渲染，通过 HUD 查询 v4 诊断。
- Game 水体增加多频动态法线和按归档恒星计算方向的海面反光。既有水云增加分星光照和体积自阴影近似。轨道质控、低空加载与 P2.4 边界照旧。

[科学报告](development/P238_SCIENCE_REPORT.md) · [实机美术](development/P238_ART_REPORT.md) · [验收矩阵](development/P238_ACCEPTANCE.md)
