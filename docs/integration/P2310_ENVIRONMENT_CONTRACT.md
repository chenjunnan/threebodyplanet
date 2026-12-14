# P2.3.10 环境契约

- `GET /api/v1/environment/{run}/point` 可选 `surface_dynamics=1`。未请求此字段时继续使用原结构。支持时返回 `p2310_wind_spectrum_v1`，含环境、地貌及查询时刻绑定和物性源哈希。波长 m、角频率 rad/s、振幅 m，东/北为该海面经纬度局部 ENU。状态为 `PARAMETERIZED_DISPLAY`、`CALM` 或 `UNAVAILABLE`。无可用水面时字段为 null。
- `GET /api/v1/liquids/capabilities` 暴露十类参考及生产状态。饱和纯液体范围和正式世界状态分别记录。`mixture_references` 包含氮–甲烷实测等温线和独立的低压 HEOS 插值参考。两项均为 `REFERENCE_ONLY`，带来源哈希、适用域和低压密度验收状态。新增 `p2310_ch4_n2_measured_density_v1`，记录单个实测液相状态、kg/m³ 密度与扩展不确定性。该条目状态为 `REFERENCE_ONLY`，采样方式为 `EXACT_MEASUREMENT_ONLY`。甲烷的 `production_status` 仍为 `UNAVAILABLE`。
- Game 场景增加由归档库存判定的 `atmospheric_inventory_status`。旧客户端兼容新增字段，旧服务的 Game 客户端在缺字段时仍可使用现有压力判据。
- `WorldManifest` 1.0.0 保留原字段，可额外发现 `liquid_resources.surface_dynamics`、`liquid_resources.capabilities`、`cloud_resources.morphology_diagnostics` 与 `weather_resources.wind_profile`。向带现有查询参数的波谱资源追加 `t_s`、`latitude_deg` 和 `longitude_deg`。`unavailable_features` 明确标记地质事件及科学归档岩石分布未就绪。已有快照格式保留。
- 暂未发布多液体储库、活跃地质、多层天气、岩石分布新契约。未来读取端继续以来源哈希与科学有效区间为准。

`GET /api/v1/environment/{run}/cloud-morphology` 与大气接口使用相同的时间和经纬度参数。响应返回按 M01–M48 顺序排列的逐项门控与 `selected_morphology`。只有成分相容且每个门控均为 PASS 时参与加权选择，缺字段返回 UNAVAILABLE。现有 v1 档案缺少已校验的颗粒光学，保留所选形态为空，现有通用水云仍可用。

有显式 `closed_water_basin` 参数的世界修订在 `liquid_resources.closed_water_basin` 发布快照入口。`liquids.closed_water_basin_status` 为 `PRESENT`、`DRY` 或 `UNAVAILABLE`。`PRESENT` 的数据包含 H₂O 库存 kg、液位和鞍点 m、角度网格和连通行区间。行区间形如 `[row,start,end,...]`，列右边界排除，经度跨反经线时取最短偏移。数据绑定世界修订、地形、环境和参考物性哈希。地表网格、支撑碰撞和轨道遮罩使用该连通范围与液位。无此参数的历史修订保持原有路径。

`environment/{run}/atmosphere` 可返回 `dry_parcel_buoyancy`。它限制在以氮氧为主的列上，用干绝热抬升计算正负浮力功。湿对流仍需潜热、凝结与夹卷等证据，当前结果保留 `UNAVAILABLE`。[干绝热参考](https://courses.ems.psu.edu/meteo300/node/666)

带 `p2310_candidate_config_sha256` 来源标记的世界会在 `/point` 和世界快照返回
`procedural_environment`。入口可从 WorldManifest 的 `procedural_environment_resource` 发现。
模型 `p2310_procedural_environment_v1` 的质量为 `PROCEDURAL_GAMEPLAY_PRIOR`。

- `nonwater_liquids` 对甲烷、氨和二氧化碳比较归档分压与纯物质饱和压，保留表的温度域和来源哈希。
  `CONDENSATION_PLAUSIBLE` 表示存在凝结条件的候选，库存为未知。
- `water_weather` 在每个环境网格内每 3 小时采样一次。局部三恒星入射通量、气温、相对湿度和水汽柱量
  决定有云概率及条件降水概率。真空禁用，缺少输入时返回不可用。Game 面板显示程序化状态，无归档降水时可按该状态显示雨雪粒子。
- `volcanic_vent` 每网格每 24 小时尝试一次。三恒星潮汐张量的局部径向分量、当地离心加速度与地表温度
  决定候选概率。D07 使用低温冰火山设定。输出是网格尺度候选，供 Game 面板显示。
- 随机数由模型版本、环境归档 SHA-256、网格编号、窗口编号及过程名生成。响应保留环境和轨道哈希、
  窗口及插值时刻，正式环境的云水量、降水率、液体库存和地质事件仍由各自的归档契约提供。

## 双盆地与冷岩分布

单湖 `p2310_closed_water_basin_v1` 继续拒绝超容量库存。新修订可显式选择
`p2310_paired_water_basin_v2`。根对象的 `inventory_kg` 为总划拨量，`retained_kg`
为主湖保留量，`spilled_kg` 为向下游转移的质量。无溢流时 `receiver` 为 null。
有溢流时，`receiver.retained_kg` 等于转移量，不能再将转移量累加到总库存。
接收湖沿用同一经纬网、密度、时间覆盖和高度基准，独立给出 `spans`、`level_m`、
`bottom_m`、`capacity_m3` 和 `wet_cells`。区间表示连通的储水范围，实际水深还需比较
当地地面高度。涌出网格、多出口、接收湖超容量或与海面重叠时不发布双湖水面。
客户端应先检查模型版本，忽略不支持的扩展。两种模型的结果均由 `source_sha256` 绑定。

启用显式冷岩先验的修订在 WorldManifest、场景和快照的 `terrain` 下发布相同的
`rock_distribution_prior`。模型为 `p2310_cold_rock_distribution_v1`，质量标为
`PROCEDURAL_VISUAL_PRIOR`。SHA-256 覆盖除 `source_sha256` 外所有字段的 UTF-8 规范
JSON，按键名排序、无空格，包含世界定义与地形哈希。客户端在加载前核对修订、地形和摘要。
候选哈希除以 4 余 0 时允许选择冰造型，仍需现有冰面门控。没有先验的旧世界沿用原有逻辑。
`unavailable_features.rock_distribution` 仍指科学归档缺失，不能据此推断矿物或冰川历史。
