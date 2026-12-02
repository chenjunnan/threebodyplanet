# P2.3.1 环境美术和工业装备实现

本阶段以可运行的资产管线、地表表现与工业装备为重点。游戏继续按现有科学归档读取光学和天气，P2.3 的坐标、任务状态和存档格式沿用原契约。程序装饰使用独立 `p231-dressing-v1`，美术文件使用 `p231-art-v1`。

| 阶段 | 模块 |
| --- | --- |
| a | Blender UV、PBR、三档 GLB、Basis、清单和 Khronos 验证 |
| b | 10 种地表图集、28 种岩石、装饰批量实例、航线排除带 |
| c | 三星光晕、远景透视、高档近景阴影、天气和可选后处理 |
| d | 10 项便携设备、10 项地表设备、8 项设施、机械动画 |
| e | 资产挂点、装配和真实扫描动作、腕部终端与背包 |
| f | 工坊、版本与资源管理、科学参考模式和完整浏览器验收 |

`/game/?mode=art-preview` 打开独立预览，`?mode=optics-reference` 关闭写实光晕和压力艺术薄雾。正常游戏可加 `?post=1` 启用 HDR 缓冲、低强度 Bloom 和 FXAA。资产工坊另有 ACES 显示选项，正常游戏的光学星盘仍使用已编码的 P1.2 输出。

[美术方向](art/ART_DIRECTION.md) · [资产管线](art/ASSET_PIPELINE.md) · [环境](art/ENVIRONMENT_ART_SPEC.md) · [材质](art/MATERIAL_LIBRARY.md) · [装备](art/EQUIPMENT_ASSET_SPEC.md) · [设备动画](art/DEVICE_ANIMATION_SPEC.md) · [来源及许可](art/ASSET_LICENSES.md) · [实测报告](development/P231_ART_REPORT.md)
