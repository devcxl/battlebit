# 备份与恢复手册（M5）

- 脚本：`scripts/backup.sh`、`scripts/restore.sh`
- 演练记录：`docs/dev/m5-rehearsals.md`（本地真实 Compose 栈备份→删库→恢复→校验通过）
- 范围：MySQL（`api` 是唯一写入者，使用 `mysqldump --single-transaction --routines --triggers --events --databases`）；env/密钥/TLS 证书不在 dump 内，需另行加密备份（见 `docs/dev/ops/secrets.md`）。

## 1. 备份

```bash
# 生产（compose 含 prod override 时传两个 -f）
./scripts/backup.sh \
  --env-file /etc/battlebit/app.env \
  --project battlebit \
  --compose-file docker-compose.yml \
  --compose-file docker-compose.prod.yml \
  --out /var/backups/battlebit

# 本地开发（默认 docker-compose.yml + .env）
./scripts/backup.sh --out backups
```

产物（目录 `700`，文件 `600`，`umask 077`）：

- `battlebit-db-<UTC时间戳>.sql.gz`：gzip 压缩的一致性快照（InnoDB `--single-transaction`）；
- `battlebit-db-<时间戳>.sql.gz.sha256`：SHA-256 校验文件；
- `battlebit-db-<时间戳>.manifest.txt`：时间、项目、compose 文件、git commit、大小、sha256、表数量、格式、`includes_secrets=false`。

脚本行为：

- 要求目标 compose 项目 `mysql` 服务健康，否则失败退出；
- 写入临时文件、`gzip -t` 校验、非空检查后原子 `mv`；
- 默认保留 14 天且至少保留最近 20 份（`--retention-days` / `--keep`）；日志打印归档路径/大小/sha256；
- 退出码非 0 表示备份失败，可用于 cron/监控告警。

### 定时与异地

示例 cron（每日 03:15 UTC，失败由监控/邮件告警）：

```cron
15 3 * * * /opt/battlebit/scripts/backup.sh --env-file /etc/battlebit/app.env --project battlebit --compose-file /opt/battlebit/docker-compose.yml --compose-file /opt/battlebit/docker-compose.prod.yml --out /var/backups/battlebit >> /var/log/battlebit-backup.log 2>&1
```

建议再将 `/var/backups/battlebit` 通过加密通道/对象存储生命周期同步到异地；env、JWT 私钥、OAuth secret、Caddy ACME 卷单独用 `age`/`gpg` 加密备份并离线保管恢复口令。

## 2. 恢复（短维护窗口）

```bash
# 先确保生产 env 文件权限正确（600），恢复脚本会自动停止并重启 api/game/caddy
./scripts/restore.sh \
  --env-file /etc/battlebit/app.env \
  --project battlebit \
  --compose-file docker-compose.yml \
  --compose-file docker-compose.prod.yml \
  --file /var/backups/battlebit/battlebit-db-20261228T184542Z.sql.gz

# 或自动选择最近备份
./scripts/restore.sh --env-file /etc/battlebit/app.env --project battlebit --latest --yes
```

步骤与安全点：

1. 若存在 `.sha256`，先 `sha256sum -c` 校验；并做 `gzip -t`；校验失败立即退出，不触碰数据库。
2. 非 `--yes` 时交互确认覆盖数据库。
3. 确保 `mysql` 运行并等待可连接；记录当前正在运行的 `api/game/caddy`，默认先停止它们（维护窗口，避免写入冲突），退出时 `trap` 自动重新启动。
4. `gunzip -c <dump> | mysql` 恢复（dump 内含 `CREATE DATABASE`/`DROP TABLE`）。
5. 恢复后验证 6 张核心表（`t_user`、`t_user_identity`、`t_player_profile`、`t_refresh_token`、`t_match_record`、`t_match_participant`）存在，并打印各表行数与 `schema_migrations` 数量；缺失表返回非 0。
6. 服务重启后检查 `curl https://<domain>/api/health` 与关键业务（登录、`/api/me/stats`、`/api/servers`）。

## 3. 演练记录摘要

本地真实 Compose 栈（`t42-rehearsal`，`APP_ENV=production`、随机强密钥、`GAME_MAX_SESSIONS_PER_ACCOUNT=1`）：

- 备份大小 11,437 bytes，权限 `600`，目录 `700`，`sha256sum -c` 通过；
- 备份前：`t_user=36`、`t_match_record=2`、`t_match_participant=33`、`t_refresh_token=37`、`schema_migrations=1`，`t_player_profile`/`t_match_record`/`t_match_participant` 的 MD5 聚合校验值记录于 `docs/dev/m5-rehearsals.md`；
- 破坏数据：`DROP DATABASE battlebit` 后确认数据库不存在；
- 恢复脚本自动停止 `api/game/caddy` → 导入 → 校验核心表 → 重启全部服务；
- 恢复后行数与三个 MD5 校验值完全一致；备份前注册的已知账号可登录并读取战绩（`matches=1, kills=2`），`/api/health` 返回 ok。

## 4. 限制与注意

- `mysqldump` 期间会短暂持有一致性读开销，建议低峰执行；大库可考虑 `--single-transaction` 已启用但恢复时间会随数据量增长。
- 备份文件包含账号标识哈希、对局/战绩等业务数据，按敏感数据管理（权限 600、传输加密、保留期清理）。
- 脚本依赖宿主机 `docker compose` 与容器内 `mysqldump/mysql`（镜像 mysql:8.4 自带）；容器未运行时备份失败是预期行为。
- 本演练未覆盖 4C8G 真实主机磁盘/异地恢复与超大数据库耗时；上线后首次备份建议验证异地恢复和备份监控告警。
