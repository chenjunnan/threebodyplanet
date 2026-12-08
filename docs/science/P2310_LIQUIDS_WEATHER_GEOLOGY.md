# 液体、天气与地质科学边界

纯水风浪使用归档的风、气压与大气密度、地表纯水库存及有效温度，配合连续地形采样。上风水域从最近湿点向来风方向以 25 m 间隔采样至 2 km，在陆地处截断。风持续时间取最多 3600 s 的两端相干窗口，实际风史分辨率受归档限制。科氏参数随结果提供，当前模型不解大尺度环流或独立潮汐。风、风程和持续时间分别限制风浪发育。[NOAA 风浪入门](https://www.noaa.gov/jetstream/ocean/waves) · [USACE 海岸工程手册](https://www.publications.usace.army.mil/USACE-Publications/Engineer-Manuals/u43544q/636F617374616C20656E67696E656572696E67/)

波频由有限深度毛细重力波色散式推导。短程深水黏性衰减使用弱黏性近似，振幅为保守的显示参数化。原水环境求解器的源汇和库存保持归档语义。补充纯液体饱和表可查询氨和 CO₂，未越过表温区外推。液态存在、独立湖盆、地热及火山活跃度需要额外已验证的物质和能量库存。[NIST 饱和物性说明](https://www.nist.gov/publications/thermophysical-properties-selected-fluids-saturation)

## 云形态诊断接口

形态资格依赖已归档颗粒库存、相态相容列、颗粒光学与特定形态的气象门控。Gate 2 目前提供 48 项独立判定和规范哈希种子。配置权重属于视觉倾向。每个预设的正例、缺字段及负例使用明确的门控夹具测试。T04 真实云层的粒子光学仍未验证，因此未选择正式形态，S01 的真空门控为拒绝。[T04 诊断](../development/p2310-evidence/gate2/T04-morphology.json) · [S01 诊断](../development/p2310-evidence/gate2/S01-morphology.json)
