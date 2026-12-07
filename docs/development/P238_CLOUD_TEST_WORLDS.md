# P2.3.8 专用云飞行测试世界

A07 与 A08 是两个新的独立归档，分别以不同三恒星初态推演 172,800 秒。两者都通过 Game 准入。下面的链接固定到有正水云质量且有恒星照明的科学时刻与位置。

| 世界 | 成分 | 模拟时刻 | 纬度 / 经度 | 云诊断范围（离地） | 局地归档云质量 |
| --- | --- | ---: | --- | ---: | ---: |
| [A07 液态水云飞行测试](http://127.0.0.1:8765/game/?run=p238-a07-r-48398fd900fe12b5&mode=observation&t_s=162000.0&latitude_deg=61.04497562814016&longitude_deg=11.250000000000012&view_elevation_deg=12&world=p238-a07&revision=48398fd900fe12b5&terrain=44ef37f913fc3c41bf7d9cc0be65745893395527650aeb48c8004b82f05f512f&result=220d6905b11a9d73ff1f6cadd479df8db5426380a0c950fbe9d4cf379739132f) | C01 | 162000 s | 61.0450° / 11.2500° | 0–3786 m | 0.027378 kg/m² |
| [A08 水冰晶云飞行测试](http://127.0.0.1:8765/game/?run=p238-a08-r-c15d52071ae26ea2&mode=observation&t_s=169200.0&latitude_deg=22.024312837042164&longitude_deg=-78.75&view_elevation_deg=12&world=p238-a08&revision=c15d52071ae26ea2&terrain=2ab4fc36a99a3266f345954dc289d459bf0ea5a3b56c6ce69fd5a19df4ad0383&result=3c1174c0d4e07b64bbc0bf58d324c167f2babb567a010edc10a195e956ffcee5) | C02 | 169200 s | 22.0243° / -78.7500° | 0–3211 m | 0.006558 kg/m² |

凝结质量来自 v1 归档，云带和液滴或水冰晶相态由归档温压推导。A07 与 A08 的初始地表水库存为明确的配置先验。实机在地表和各自云带内的测量机位取证。A08 的云量较低，画面更稀薄。

A01 硫酸、A02 甲烷、A03 CO₂ 冰和 A05 粉尘是已有的独立科学候选。A03 的再检查发现 1,641 个样本层达到实验参考使用的 CO₂ 水冰异质成核饱和比 1.35，其中没有与归档水冰候选云带重合的层。非水云当前仍缺对应生产数据。[CO₂ 水冰成核实验阈值说明](https://doi.org/10.1029/2002JE001967)

[世界与科学时刻清单](p238-evidence/cloud-test-worlds/worlds.json) · [可恢复归档](p238-evidence/cloud-test-worlds/archives.tar.gz) · [实机画面](p238-evidence/cloud-test-worlds/game/)

恢复命令在仓库根目录执行。

```sh
mkdir -p runs
tar --skip-old-files -xzf docs/development/p238-evidence/cloud-test-worlds/archives.tar.gz -C runs
```
