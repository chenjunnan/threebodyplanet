# P2.3.10 环境契约

- `GET /api/v1/environment/{run}/point` 可选 `surface_dynamics=1`。未请求此字段时继续使用原结构。支持时返回 `p2310_wind_spectrum_v1`，含环境、地貌及查询时刻绑定和物性源哈希。波长 m、角频率 rad/s、振幅 m，东/北为该海面经纬度局部 ENU。状态为 `PARAMETERIZED_DISPLAY`、`CALM` 或 `UNAVAILABLE`。无可用水面时字段为 null。
- `GET /api/v1/liquids/capabilities` 暴露十类参考及生产状态。饱和纯液体范围和正式世界状态分别记录。`mixture_references` 包含氮–甲烷实测等温线和独立的低压 HEOS 插值参考。两项均为 `REFERENCE_ONLY`，带来源哈希、适用域和低压密度验收状态。新增 `p2310_ch4_n2_measured_density_v1`，记录单个实测液相状态、kg/m³ 密度与扩展不确定性。该条目状态为 `REFERENCE_ONLY`，采样方式为 `EXACT_MEASUREMENT_ONLY`。甲烷的 `production_status` 仍为 `UNAVAILABLE`。
- Game 场景增加由归档库存判定的 `atmospheric_inventory_status`。旧客户端兼容新增字段，旧服务的 Game 客户端在缺字段时仍可使用现有压力判据。
- `WorldManifest` 1.0.0 保留原字段，可额外发现 `liquid_resources.surface_dynamics`、`liquid_resources.capabilities`、`cloud_resources.morphology_diagnostics` 与 `weather_resources.wind_profile`。向带现有查询参数的波谱资源追加 `t_s`、`latitude_deg` 和 `longitude_deg`。`unavailable_features` 明确标记地质事件及科学归档岩石分布未就绪。已有快照格式保留。
- 暂未发布多液体储库、独立盆地、活跃地质、多层天气、岩石分布新契约。未来读取端继续以来源哈希与科学有效区间为准。

`GET /api/v1/environment/{run}/cloud-morphology` 与大气接口使用相同的时间和经纬度参数。响应返回按 M01–M48 顺序排列的逐项门控与 `selected_morphology`。只有成分相容且每个门控均为 PASS 时参与加权选择，缺字段返回 UNAVAILABLE。现有 v1 档案缺少已校验的颗粒光学，保留所选形态为空，现有通用水云仍可用。
