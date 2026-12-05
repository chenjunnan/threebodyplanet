# P2.3.8 六世界科学基准

六个候选以独立随机种子、完整冻结初态和配置进行 M5A 轨道及 v1 热环境推演，窗口均为 172,800 秒。用新目录恢复后逐一复核了初态、环境与地貌 SHA-256。基础 Game 准入和专项科学目标为独立结果。各世界空气、压力、地壳组分先验及热通量来源见机器清单。

| 世界 | 区域时间平均地表温度 | 平均气压 | 专项目标 |
| --- | ---: | ---: | --- |
| A01 硫化学云 | 426.55 K | 1,038,553 Pa | 高压硫氧化反应链与酸水液滴验证待完成 |
| A02 甲烷海洋 | 102.03 K | 141,421 Pa | 混合烃库存、甲烷凝结及海液相交换待验证 |
| A03 CO₂ 冰云 | 174.67 K | 671 Pa | 末帧 113 层单元达到固相过饱和，最大比值约 1.86。成核颗粒和完整光学资料待验证 |
| A04 水云与低角度光照 | 290.89 K | 99,995 Pa | v1 水云及水海可查询。光谱 v4 与多次散射的 Game 晚霞验收仍待完成 |
| A05 粉尘蓝色落日 | 226.39 K | 699 Pa | 地表易侵蚀库存与实测粒子相函数待验证 |
| A06 假设性酸性海洋 | 307.49 K | 159,842 Pa | 酸溶液平衡、矿物相容性和液体库存待验证 |

恢复命令从仓库根目录执行。GNU tar 的 `--skip-old-files` 可保留同名已有文件。恢复后应按归档清单检查哈希与准入。

```sh
mkdir -p runs
tar --skip-old-files -xzf docs/development/p238-evidence/science/world-archives.tar.gz -C runs
python tools/p238/audit_worlds.py runs docs/development/p238-evidence/science/worlds.json /tmp/p238-audit.json
```

[六世界归档恢复包](p238-evidence/science/world-archives.tar.gz) · [归档与配置清单](p238-evidence/science/worlds.json) · [逐时相态检查](p238-evidence/science/diagnostics.json) · [数据来源清单](p238-evidence/science/source-manifest.json)
