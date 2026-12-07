# P2.3.8-bis 方向性大气

Game 的地表相机请求带归档身份、相机绝对高度和当地地形高度的 v4。64×32 RGBA32F 光谱天空查找图由服务端计算，按方位和仰角的有符号平方根存储，增加地平线附近采样。WebGL 用真实相机方向采样，天空不再以旧屏幕渐变和经验光晕呈现。S01 的全表为零辐亮度。

Game 校验时间、位置、地形及环境哈希、相态和稳定恒星序号。材料系仍在独立渲染物理与美术参数。旧光学参考模式、超出高度域、缺少浮点纹理支持或源失配会走旧链并报告原因。轨道相机当前独立，大气透视距离 LUT 尚未实现。

[基线](../development/p238-bis-evidence/baseline/) · [方向性实拍](../development/p238-bis-evidence/sky/directional/) · [HDR 实拍](../development/p238-bis-evidence/sky/hdr/)
