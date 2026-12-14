# 液体、天气与地质科学边界

纯水风浪使用归档的风、气压与大气密度、地表纯水库存及有效温度，配合连续地形采样。上风水域从最近湿点向来风方向以 25 m 间隔采样至 2 km，在陆地处截断。风持续时间取最多 3600 s 的两端相干窗口，实际风史分辨率受归档限制。科氏参数随结果提供，当前模型不解大尺度环流或独立潮汐。风、风程和持续时间分别限制风浪发育。[NOAA 风浪入门](https://www.noaa.gov/jetstream/ocean/waves) · [USACE 海岸工程手册](https://www.publications.usace.army.mil/USACE-Publications/Engineer-Manuals/u43544q/636F617374616C20656E67696E656572696E67/)

波频由有限深度毛细重力波色散式推导。短程深水黏性衰减使用弱黏性近似，振幅为保守的显示参数化。原水环境求解器的源汇和库存保持归档语义。补充纯液体饱和表可查询氨和 CO₂，未越过表温区外推。液态存在、独立湖盆、地热及火山活跃度需要额外已验证的物质和能量库存。[NIST 饱和物性说明](https://www.nist.gov/publications/thermophysical-properties-selected-fluids-saturation)

## D02 氮–甲烷二元相平衡与湖盆

导入 Parrish 与 Hiza 的 NBSIR 74-373 表 1 中 95、100、105 K 的 23 个实测二元系点，记录原始 PDF 哈希、单位转换与 IPTS-68 温标。同一等温线内按总压内插，等温线之间仅在两条曲线共同的压力域内插。纯组分端点与混合域外条件均不用于外推。等温线上逐次留出 17 个内部点，氮摩尔分数插值最大绝对误差约为液相 0.0171、气相 0.00758。这是等温线内部的交叉校验，尚无独立温度插值误差估计。[NBS 原始测量](https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir74-373.pdf#page=151)

固定温压的封闭闪蒸计算把有限的 CH₄ 与 N₂ 库存分配到气相和液相。测试覆盖两相、全气、全液、空库存与实测域外，逐物种验证守恒，因此 C、H、N 元素同时闭合。此计算接收外部指定的温压，尚无潜热、降水、表面传质与压力随库存的反馈。

补充低压诊断使用固定版本 CoolProp 7.2.0 的 HEOS 二元逸度平衡，离线求解 94–115 K、140–160 kPa 的 110 个点，运行时在表内双线性插值。对照 Cheung–Wang 的 5 个实验点，氮摩尔分数最大绝对残差为液相 0.0114、气相 0.0309。表中心插值气相最大绝对残差小于 0.0008。干气筛选将实验残差、插值残差和 0.02 的测量余量相加，作为经验保守区间。此区间用于负例诊断，未作为生产液相的科学验收或气象概率。[低压实验](https://doi.org/10.1021/i160012a014) · [IUPAC 数值转录](https://srdata.nist.gov/solubility/IUPAC/SDS-10/SDS-10.pdf#page=413)

在 Richardson 等人的二元密度对照点（92 K、159.1 kPa、氮摩尔分数 0.116），HEOS 计算 486.54 kg/m³，实验表为 451.0 ± 0.7 kg/m³。当前未确认差异原因，当前 HEOS 密度未通过低压湖容、波谱或碰撞验收。这里的温度位于诊断表外，仅作为独立物性早期检查。[ThermoML 实验数据](https://trc.nist.gov/ThermoML/10.1016/j.fluid.2018.01.023.html)

单盆地使用共享边界连通性和首个溢流鞍点，按实际单元面积积分体积并反解水位。超过鞍点的部分单独计入下游排出量。盆地可接收体积，或将给定的有限质量库存与均匀液态密度转换为体积。保留量和溢出量分别返回，本步不分配下游储库，也不模拟分层或静水压引起的变密度。实测甲烷–氮密度查询仅接受 92 K、159.1 kPa、液相氮摩尔分数 0.116，其他有效输入返回 `UNAVAILABLE`。恒星轨道和 Game 共享地形模型上已验证一个 D02 干盆地。[干盆地数据](../development/p2310-evidence/gate1/D02/dry-basin.json)

## 云形态诊断接口

形态资格依赖已归档颗粒库存、相态相容列、颗粒光学与特定形态的气象门控。Gate 2 目前提供 48 项独立判定和规范哈希种子。配置权重属于视觉倾向。每个预设的正例、缺字段及负例使用明确的门控夹具测试。T04 真实云层的粒子光学仍未验证，因此未选择正式形态，S01 的真空门控为拒绝。[T04 诊断](../development/p2310-evidence/gate2/T04-morphology.json) · [S01 诊断](../development/p2310-evidence/gate2/S01-morphology.json)

## 重算二元密度对照

用 Python 3.11 安装已固定哈希的 CoolProp 7.2.0 Linux x86-64 wheel，然后在仓库根目录执行命令。输入分别为 ThermoML 的原始 JSON、NBSIR 78-894 PDF，以及用于安装的 wheel。工具校验三者的 SHA-256。仓库保存数值转录和对照结果，原始论文与数据文件由公共档案提供。[ThermoML 原始 JSON](https://trc.nist.gov/ThermoML/10.1016/j.fluid.2018.01.023.json) · [NBSIR 78-894 原始 PDF](https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir78-894.pdf) · [CoolProp 7.2.0](https://pypi.org/project/CoolProp/7.2.0/)

```bash
PYTHONPATH=src python tools/p2310/audit_methane_density.py \
  richardson.json nbsir78-894.pdf "$COOLPROP_WHEEL" density-audit.json
```

## 双盆地有限库存

D01 的双盆地修订采用单次静态分配。先扣除全局初始液态水柱中的划拨量，再用同一
参考密度将质量换算为体积。主湖按四邻接首个鞍点蓄水。以鞍点为上界标记连通区域，
移除主湖和等高鞍点后，从剩余最低格独立重算接收盆地。要求接收盆地与剩余区域完全一致，
且两个盆地的首个鞍点等高。连通区域接触网格边界时无法确认水的去向。若存在溢流且不能
确定接收者，或水量足以漫过两个盆地，则返回不可用。两盆地相变、蒸发、径流时间和
漫顶后的并湖演化仍未求解。[D01 质量账](../development/p2310-evidence/gate1/basin/D01-paired.json)
