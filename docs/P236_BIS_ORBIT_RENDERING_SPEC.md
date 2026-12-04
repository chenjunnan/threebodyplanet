# P2.3.6-bis 高空与轨道观察

Game 以已准入科学归档的四体体心位置、半径、自转轴、时刻和冻结地貌作为输入。区域渲染沿可见地平线扩展 Cube-Sphere 覆盖，轨道渲染用同一高度函数生成二次采样网格和行星表面材质。高空缩放保持 SI 几何角尺寸。物理与科学状态留在双精度坐标中。

轨道面板支持低轨参考、二体同步参考、行星全貌、系统总览、目标锁定和回返。放大标记模式在 HUD 标明。轨道高度保持与自动环绕是受控观察。科学模式的既有光学路径继续由原接口提供。

[坐标](rendering/COORDINATE_SYSTEMS.md) · [多尺度渲染](rendering/PLANET_MULTISCALE_RENDERING.md) · [观察控制](rendering/ORBIT_OBSERVATION.md) · [恒星导航](rendering/STAR_NAVIGATION.md)
