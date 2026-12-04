# Game 资产生产

`assets/source/catalog.json` 是可编辑目录，`tools/art/modeling.py` 与 `textures.py` 是原始建模和纹理配方。生产命令运行 Blender Python 4.5 LTS、Khronos KTX-Software 4.4.2 及 Khronos glTF Validator。

```bash
python -m venv .venv-art
source .venv-art/bin/activate
python -m pip install -r tools/art/requirements.txt
# 使用本机的 KTX-Software 4.4.2 toktx 路径
export TOKTX=/path/to/KTX-Software/bin/toktx
export KTX=/path/to/KTX-Software/bin/ktx
(cd game && npm ci)
python tools/art/fetch_p235_sources.py
python tools/art/build_assets.py --profile development
python tools/art/build_assets.py --profile production
python tools/art/build_assets.py --profile production --asset scanner
python tools/art/validate_assets.py
(cd game && npm run build)
```

开发档输出至 `assets/generated/development/art`，生产源产物输出至 `game/public/art`，Vite 把后者复制到 Python 静态包目录。运行游戏时只使用打包结果。生产版本包含三档 GLB，采用分级倒角、结构省略和形体面数减少。纹理为 UASTC/Basis KTX2 加 Zstandard，低档 PNG 提供回退。本阶段使用标准无网格压缩 GLB。

需要用低分辨率开发图集预览时，在 `game/` 执行 `THREEBODY_ART_PROFILE=development npm run dev`。生产发布保持默认配置。

每项资产记录内容哈希、模型版本、字节数、三角面、材质、包围盒、LOD、碰撞分类和交互挂点。构建根据源配方、工具版本、配置与已有文件校验值复用缓存。`--force` 重算资产。验证同时检查本地清单、KTX2 头、GLB 几何 UV/法线/附件和 Khronos Validator 结果。

- Blender 的 [glTF 导出说明](https://docs.blender.org/manual/en/4.5/addons/import_export/scene_gltf2.html)
- Khronos 的 [KTX 工具](https://github.khronos.org/KTX-Software/ktxtools/index.html) 和 [glTF Validator](https://github.com/KhronosGroup/glTF-Validator)

[P2.3.5 扫描、宇航服与地表来源](P235_ASSET_PROVENANCE.md)
