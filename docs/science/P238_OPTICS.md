# P2.3.8 分层可见光谱参考

v4 以 M5A 恒星世界线、归档成分和 P237 的分层温压诊断为输入。以球形层交线积分分拆 Rayleigh 与吸收光学深度，使用有限盘面地平线裁切，提供每星 380–780 nm 的 81 波段直射谱。方向散射以分段单次 Rayleigh 近似计算，近远段遇到地表均截断。恒星各自求解，在线性波段中相加再转换到 XYZ/sRGB。

此分支的 v4 没有 UV 或近红外、粒子相函数、多次散射、折射或 PSG 独立对照，相关项为 `UNAVAILABLE`。现有星球和场景着色保留 v3。测试覆盖十一入射角、地平线天空、真空及三恒星波段叠加。

[实际 A04 低角度查询](../development/p238-evidence/science/A04-sunset-spectrum.json) · [NASA PSG 模型](https://psg.gsfc.nasa.gov/helpatm.php)
