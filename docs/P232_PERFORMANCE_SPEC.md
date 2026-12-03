# P2.3.2 游戏渲染性能

高档使用完整 PBR、三轴取样、近处法线和 ORM。中低档使用单轴一次颜色采样与顶点层理，纹理随距离淡出，保留程序几何和逐星直接照明。默认关闭 WebGL 上下文 MSAA，支持 ?msaa=1 复核。高档可启用 ?post=1 的后处理。

可选自适应分辨率按 2.4 s 帧时窗口更新，42 ms 以上降低画布分辨率、24 ms 以下恢复。硬件缩放限制为所选档位的 1 至 1.6 倍，UI 继续采用 CSS 像素。科学归档秒数、地形碰撞和存档格式独立于画布缩放。

tools/art/benchmark.py 保留同一归档夹具、固定视角、1280×720 外部窗口及路线。--quality、--query 与 --frames 支持实验分组。profile 参数可关闭 surface、rocks、devices、character、weather、shadows、haze 或 sky。分析模式隔离正常玩家存档。

[实测与限制](development/P232_PERFORMANCE_REPORT.md)
