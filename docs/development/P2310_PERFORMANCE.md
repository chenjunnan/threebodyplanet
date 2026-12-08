# P2.3.10 性能状态

A07 三轮软件 WebGL2 基线使用 SwiftShader、640×400 窗口、中画质。完整诊断里的 P50 分别为 132.4、136.6、131.7 ms，P95 分别为 243.6、172.1、173.7 ms。日志另存每轮测量窗口与帧数据。未暴露 GPU 计时查询。[三轮原始记录](p2310-evidence/gate0/baseline/)

Chromium 的默认 WebGL2 走 SwiftShader。强制 Vulkan 时仅找到 SwiftShader WebGPU fallback 适配器。本机的 DRM 节点来自 `vgem`。实体 GPU 双后端对比与 15–30 分钟稳定性验收待执行。[实际适配器探测](p2310-evidence/gate0/browser-adapters.jsonl)

A07 在强制软件 Vulkan 的 Game 复测中曾创建 WebGPU 设备，随后报告 `WEBGPU_DEVICE_LOST`，实际场景由 SwiftShader WebGL2 恢复运行。[Game 后端诊断](p2310-evidence/gate0/webgpu-fallback/A07-webgpu-1.json)

A07 在同一个归档机位完成了首轮直接云、独立云目标和加入上一帧重投影的实拍对照。中画质独立目标为 213×133，主画面为 426×266。独立目标存储预乘云辐亮度与视空间深度，合成按地表深度筛选邻域。重投影在地貌原点、视角变化、科学时间、云源或尺寸变化时拒绝复用。三种场景的 WebGL 错误码均为 0。当前使用 `cloud-target=1` 开启，并可加 `cloud-history=1`。这组短测未用于推断实体 GPU 提速。独立三恒星光照缓存、轨道路径和跨后端对比待完成。[首轮截图与运行数据](p2310-evidence/gate0/cloud-target/)

T04 低空对照发现，实验云目标在云内的缩放重建会露出横向地形条纹。镜头位于当地归档云层内时切回全分辨率光线步进，离开该云柱后恢复独立目标。这个策略保留云内画质，提高了该段的渲染成本。修复后的 T04 地面三种路径复测均报告 WebGL 错误码 0。[地面复测与诊断](p2310-evidence/gate2/T04-cloud-target/) · [云内画面对照](P2310_ART.md)

上表图像验证中的帧时间受并行回归影响，未作为独立性能结论。逐帧及 GPU 字段保存在原报告中。
