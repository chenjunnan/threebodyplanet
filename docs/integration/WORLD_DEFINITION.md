# 世界定义

world-definition-v1 保存于工件目录 world_definitions 下。逻辑 world_id 标识目录中的世界，M5A 初态内部仍有满足 S0 的 candidate ID。配置 SHA-256 覆盖逻辑身份、名称、冻结输入、父版本和生成来源。其前 16 个十六进制字符用于 revision ID，组合为 world_id-r-revision 作为运行 ID。初态、配置、环境结果和地形分别拥有哈希。

现有初态、LongRunSettings、IntegratedEnvironmentConfig 及 TerrainDefinition 共同构成输入。提交前检查 S0、轨道地表半径和重力、自转及采样间隔。派生版本可在核验初态和积分设置后，以 orbit_source_run_id 引用原物理档案，并建立独立的环境归档。旧玩家档依旧按运行、初态哈希和环境结果哈希读取。
