# P1.2 大气光学与三星显示规格

模型 ID 为 `atmospheric_optics_v3`，独立响应 schema 为 `atmospheric-optics-v3.0.0`。
旧三波段基准继续由 `planet-exploration-v9` 的 `atmospheric_optics` 和 `sky` 字段表达。
新字段是只读派生结果，四体引力、恒星光度、轨道采样以及积分归档的模型与 SHA-256 均沿用原有定义。

## 分子柱和光谱

设行星参考半径为 `R`，大气柱近似等温、静水平衡和定重力。设 `p_g` 为气相柱压强，
`T` 为柱代表温度，`M` 为平均摩尔质量，`g` 为归档重力。

```text
H = R_gas * T / (M * g)
N = N_A * p_g / (M * g)
N_i = x_i * N
tau_R(lambda) = sum_i N_i * sigma_R_i(lambda)
tau_A(lambda) = sum_i N_i * sigma_A_i(lambda)
tau_ext(lambda) = tau_R(lambda) + tau_A(lambda)
T_ray(lambda) = exp(-tau_ext(lambda) * A)
```

M7.3 场景使用同一点响应的气体摩尔分数、气相分压之和以及气温。总压同时作为适用性指标。
云凝结物和超临界水库存影响归档总压，分子柱采用气相部分。科学场景使用其显式或随机先验混合物、
参考分子量和全局温度代理。所有运算采用 SI。气柱指定 `h` 为观察点相对参考半径的高度，
从观察点到 `h+32H` 的球壳顶按 48 点 Gauss–Legendre 积分 `e^{-(r-R)/H} ds/H`，得到
路径因子 A。参考半径以下的大气路径按参考面计算并标记。几何地平线高度为
`-\arccos(R/(R+\max(0,h)))`。

81 个波长点覆盖 380–780 nm，间隔 5 nm。每种气体使用 `\lambda^{-4}` Rayleigh 近似。
N₂、CO₂、CH₄、Ar 采用 532 nm 实测锚点，其余气体按 NIST 实验静态极化率体积
`\alpha` 使用各向同性偶极近似 `128\pi^5\alpha^2/(3\lambda^4)`，忽略极化率随频率变化和
退偏振。系数对低密度分子柱有解释力。[Sneep 与 Ubachs，2005，表 2](https://www.few.vu.nl/~wimu/Publications/Rayleigh-2005.pdf) · [NIST CCCBDB 实验极化率](https://cccbdb.nist.gov/pollistx.asp)

NO₂ 吸收使用 294 K 实验谱，SO₂ 使用 293 K 实验谱。两条曲线按每个中心波长 ±2.5 nm
做等距 501 点的非负截面平均，再由 cm² 转 m²。原数据覆盖之外按零贡献处理。
N₂、O₂、CO₂、CH₄、H₂O、H₂、He、NH₃、Ar 的吸收带当前省略。特别是高水汽、SO₂ 在
395 nm 以上及 NO₂ 实验区间之外的颜色只能定性解释。[Vandaele 等，1998](https://doi.org/10.1016/S0022-4073(97)00168-4) · [Bogumil 等，2003](https://www.sciencedirect.com/science/article/abs/pii/S1010603003000625) · [MPI-Mainz UV/VIS Spectral Atlas](https://doi.org/10.5194/essd-5-365-2013)

`resources/atmospheric_optics_v3.csv` 保存离线参考表。CIE 色匹配函数由官方 1 nm 数据取样，
派生的 CIE 三列采用 CC BY-SA 4.0。官方 CSV 的 SHA-256 为
`fa663e3535a7e0763a745993a1f0a192eb0275ac46ad2d1befd7626841e713c1`。
NO₂ 和 SO₂ 上游 SHA-256 依次为
`d59938d7dc2bc94abdd15d1225f5adc807830ff58a338f60c2b1c0297dfc0b93` 和
`2360a40c023616473d116f3317a6db6625307810c7b4669cd5b0c7d9fc1ddfd0`。
[CIE 2019 数据和归属](https://doi.org/10.25039/CIE.DS.xvudnb9b) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)

## 恒星、天空和颜色

恒星有效温度来自 `T_\mathrm{eff}=(L/(4\pi R_\star^2\sigma))^{1/4}`。
黑体谱使用 Planck 曲线，按 `σ T_eff⁴` 归一化为波段能量份额，再乘
观察点计算的 `L/(4\pi d^2)`。恒星几何角半径来自 `\arcsin(R_\star/d)`。
有限盘以圆段解析可见面积和 24 点盘面条带积分做透射平均。盘面平均直达透射与
可见盘面比例分别输出。几何遮挡影响 `disk_integrated_visible_irradiance_w_m2`，
并且不会产生大气散射源。

天空沿每颗恒星的可见盘面采样计算单次相互作用代理。使用出射路径 Aᵥ、入射路径 Aₛ
和散射角 θ。

```text
S(lambda) = (tau_R/tau_ext) * (-expm1(-tau_ext*A_s))
            * exp(-tau_ext*A_v/2) * (3/(16*pi))*(1+cos(theta)^2)
```

零总深度时散射为零。吸收只分走相互作用或削弱出射能量，此近似中的吸收增加不会在
固定 Rayleigh 情况下增强散射。Rayleigh 相函数与半柱逃逸是模型近似。
输出 `band_radiance_proxy_w_m2_sr` 为方向性波段代理。P1 用当前相机朝向查询，
单个方向色着色整片天空。科学场景采用观察点天顶参考色。

各波段乘 CIE 1931 2° 匹配函数得 XYZ，使用 D65 XYZ→线性 sRGB 矩阵。
未裁剪线性量用于检查。屏幕值先裁剪负值，再按峰值色调映射，盘面和天空使用不同曝光常数，
最后使用分段 sRGB 编码。星盘在显示线性空间把直射分量加入仍有余量的前景天空。合成后编码为
`composited_display_srgb`，从而避免微弱星盘遮住前景散射。曝光和像素颜色属于显示层。
球面整体视图用 650/550/450 nm 的深度
做显示级边缘消光，对地面反照和大气亮度仅做全局近似。
[CIE 标准观察者数据](https://www.cie.co.at/datatable/cie-1931-colour-matching-functions-2-degree-observer) · [W3C 色彩转换](https://www.w3.org/TR/css-color-4/#color-conversion-code)

## 数据契约与性能

在 `/api/v1/environment/{run_id}/point` 的常规查询上同时提供
`observer_height_m`、`view_elevation_deg`、`view_azimuth_deg`，即可获得
`atmospheric_optics_v3`。方位角从北向东，局部方向数组顺序为东、上、北。
响应包含光学模型、参考光谱表 SHA-256、气柱、波长网格、三颗恒星、天空、适用性警告和
光学结果 SHA-256。OpenAPI 提供独立的 `AtmosphericOpticsV3` 响应定义。
来源包括归档初态、环境配置、强迫、结果、观察点与两个时间括号。
P1 验证初态与环境结果标识。浏览器只从返回的两份已验证相对位置做显示插值，
在括号之外保持边界。光度和热、天气模型均在归档端确定。

客户端以固定运行、环境结果、时刻、网格单元、经纬度、海拔和观测方向作为最近成功响应的
身份与失效条件。常规请求最短间隔 500 ms，上一请求未完成时等待。时间变化 120 s 或自转相位
变化约 0.5°、经纬度变化 0.02°、海拔变化 5 m、视线方向变化 2°、换网格单元或越过轨道
括号后请求更新。显式传送和时间跳转立即使光学显示失效。服务器缓存波长表、气体截面和各星
本征黑体谱。每渲染帧只有显示位置、几何裁切和颜色平滑。P1 每颗星盘仅绘制一个四边形，
在射线空间解析裁切真实角半径和几何地平线，
低于 `1e-9 W/m²` 的盘面积分可见辐照不绘制。散射延迟和显示平滑不影响查询来源时刻。

## 适用边界

有效显示定位为低阶可见光近似。高压、强吸收、高水汽、厚光学柱、过厚气包、低仰角和大角径
恒星会返回相应定性警告。超临界含水包层或气柱输入不足时光学显示不可用。云量从 M7.3 透传，
云雾、降水为独立视觉层，气溶胶光学深度目前为 `null`。恒星谱线、气体压力展宽、折射、
多次散射、地形对高层气柱的投影和薄暮散射属于后续模型范围。
