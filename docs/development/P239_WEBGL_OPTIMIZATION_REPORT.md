# WebGL2 云优化与未完成项

Shader 跳过零消光和零透明度样点，从而避开这些点的三恒星云内阴影采样。小型科学云场纹理在同尺寸的更新中复用。全球天气图保持原始逻辑尺寸与生成器，以最多 512 KiB 的数据分批上传。整体准备完成后再切换到有 mipmap 的新图，科学格与归一化无变化。

本轮采样显示 WebGL2 的 A07 P95 小幅下降，P99 略增，完整天气图的可用时间因分批而延后。独立云体渲染目标、深度感知上采样、时间重投影、三恒星云内透射率缓存、按可见区生成天气块及高档长航仍未验收。

[性能证据](P239_PERFORMANCE_REPORT.md)

[云带前后](p239-evidence/before-after/A07-comparison.jpg) · [落日前后](p239-evidence/before-after/A04-comparison.jpg) · [轨道前后](p239-evidence/before-after/T03-comparison.jpg) · [八景原始截图及来源](p239-evidence/webgl/)

A04 用实际飞行控制完成了地面起飞、进入诊断云层和返地。Low，录屏 960×600、50.76 秒，峰值取证离地约 2080 m。该片段未包含轨道长航。[实机连续录屏](p239-evidence/flight/A04-continuous.webm) · [阶段画面及来源](p239-evidence/flight/)
