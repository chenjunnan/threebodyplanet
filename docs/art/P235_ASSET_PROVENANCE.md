# P2.3.5 资产来源

[固定的源文件 URL、文件 SHA-256、作者和扫描尺寸](../../assets/source/p235-sources.json) · [运行文件清单与哈希](../../game/public/art/manifest.json)

| 资产 | 作者或来源 | 原始扫描宽度 | Game 重复尺度 |
| --- | --- | ---: | ---: |
| 层状岩 | James Ray Cock、Dario Barresi、Jenelle van Heerden · [Cliff Side](https://polyhaven.com/a/cliff_side) | 1.83 m | 8 m |
| 深色火成岩 | Amal Kumar · [Dark Rock 02](https://polyhaven.com/a/dark_rock_02) | 2.00 m | 4 m |
| 断裂岩 | Dario Barresi、Dimitrios Savva · [Rock Boulder Cracked](https://polyhaven.com/a/rock_boulder_cracked) | 1.39 m | 4 m |
| 富铁红褐岩风格 | Greg Zaal、Dario Barresi · [Rock Face](https://polyhaven.com/a/rock_face) | 2.38 m | 4 m |
| 砂砾 | Dario Barresi · [Sandy Gravel 02](https://polyhaven.com/a/sandy_gravel_02) | 2.53 m | 2 m |
| 粗砂角砾 | Rob Tuytel · [Rocks Ground 08](https://polyhaven.com/a/rocks_ground_08) | 3.00 m | 2 m |
| 干裂 | Dario Barresi、Dimitrios Savva · [Mud Cracked Dry 03](https://polyhaven.com/a/mud_cracked_dry_03) | 1.50 m | 2 m |
| 冰雪、冰岩合成源 | Rob Tuytel · [Snow 04](https://polyhaven.com/a/snow_04) | 4.00 m | 4 m |
| 一般岩石 | Dimitrios Savva、Rico Cilliers · [Rock Boulder Dry](https://polyhaven.com/a/rock_boulder_dry) | 1.80 m | 8 m |
| 熔融 | Three-Body Planet 贡献者 · 离线参数化配方 | 视觉配方 | 4 m |

扫描材质来自 [Poly Haven CC0 许可](https://polyhaven.com/license)。使用 1K 源图。BaseColor 作为 sRGB 编码值保存，Game 高档着色器显式转换，标准材质路径消费显示 RGB。法线保留 OpenGL +Y 约定并在重采样后归一化。ORM 的三个线性通道依次为 AO、粗糙度和金属度。矿物表面的金属通道设为零。高度源用于可追溯的离线输入，游戏中的地表高度由原有地形契约提供。高、中、低图集为 2048²、1024²、512²，4×4 槽位。低档提供 PNG 回退。图集使用 KTX2 UASTC 与 mip 链。

宇航服使用 [tevy Astronaut in Spacesuit v1](https://tevy.dev/models/astronaut) 的三个 CC0 GLB。构建时解包 meshopt，将 ETC1S 颜色转换为本地解码器支持的 UASTC sRGB。源骨架与蒙皮保留。项目追加姿态片段、跑步变体、九个物理挂点和同网格的第一人称手臂索引。现有生命维持设备以较小模块安装于源背包外壳。原程序化角色是受控回退。角色、扫描材质与岩石加载采用随包资源。

现场岩石为项目原创 Blender 配方，确定性生成断面、薄层、倒角与砾石组。运行时以世界坐标给多数岩石套用与附近地面相容的共享材质。已有设备继续复用各自的稳定 ID 与源许可。

## 重建

```bash
cd game && npm ci
cd ..
python tools/art/fetch_p235_sources.py
python tools/art/build_assets.py
python tools/art/validate_assets.py
cd game && npm run build
```

构建使用 `tools/art/requirements.txt` 的 Python 依赖与 Khronos KTX-Software 4.4.2。可通过 `--toktx` 和 `--ktx` 指定工具，以及通过 `--scan-dir` 指定已验证的离线缓存。用户提供的原图和 AI 对照板未纳入运行资产和提交文件。
