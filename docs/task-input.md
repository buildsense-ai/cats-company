# 大文件任务输入：先上传，再选择算力机

在**自己的电脑**上运行 [task_input.py](../scripts/task_input.py)（Python 3.9+，仅标准库）。它把一个非空普通文件分片上传到 Cats 配置的私有 ZOS。输入与聊天附件、输出下载相互独立。适合本地有大文件且希望开机前上传完的场景；若已有机器可直接读取的数据源，可沿用直接拉取。多一次存储和读取可能更慢，也可能产生存储、流量和租机费用。

## 使用

请先确认所在站点已启用本功能，账号可使用 ECS 租机。以下命令在仓库根目录执行，把 `https://cats.example.org` 换成自己确认可信的 Cats HTTPS 根地址。每次按提示输入用户名或邮箱及密码；CLI 使用现有 `/api/auth/login`，只在进程内持有 JWT。不要在 Agent 终端或聊天里输入路径、密码或 token。

```sh
python scripts/task_input.py --help
python scripts/task_input.py --server https://cats.example.org upload "./dataset.tar"
```

1. 先在本地计算分片摘要。**记下打印的输入 ID 和 UTC 过期时间**，不要改动源文件。上传不要求已有租单，不会开机。文件上限 512 GiB，分片 128 MiB，末片可更短。顺序上传，上传前会读一遍源文件。
2. 如有中断，用相同账号、同一文件和原 ID 续传。CLI 重新核对文件大小和全部摘要，跳过 ZOS 已确认的片。合成响应丢失时也可以查状态或续传。下方 `INPUT_ID` 替换成实际值。

```sh
python scripts/task_input.py --server https://cats.example.org status INPUT_ID
python scripts/task_input.py --server https://cats.example.org upload "./dataset.tar" --resume INPUT_ID
```

3. 显示已合成后再按原流程租机或选择已有租单。取租单的 `quote_id`（`ecs_` 加 32 位小写十六进制）和从 0 开始的 `machine_index`，确认机器已交付、剩余时间和 `/root` 分区空间足够。以下 `QUOTE_ID` 替换成实际值，`0` 表示首台。只选自己信任的机器，具备该机 root 权限的进程能读到文件。

```sh
python scripts/task_input.py --server https://cats.example.org pull INPUT_ID QUOTE_ID 0
```

4. 保持 CLI 运行，它逐片触发拉取；中断可重跑相同 `pull`，匹配的分片不重复下载。收到最后一片后，机器分批重读并核对所有分片的 SHA-256，发现损坏只补对应片。请为终检预留磁盘读取时间，并使用新版脚本自动续检。只有打印机器路径 `/root/cats-inputs/INPUT_ID` 后才可交给任务使用。`.partial` 和 `.verify` 是机器上的未完成数据和校验进度，请勿改写。已交付文件如被修改，脚本会拒绝覆盖，请先自行备份并移走该文件再拉取。脚本不会自动续租、提交任务或释放租单。

`pull` 返回 `verified_parts` 时继续请求最后一片；返回 `repair_part` 时重新请求指定片，再请求最后一片。两种响应均不含 `path`。只有收到 `path` 才算交付完成。

## 协议和运维条件

- 默认关闭。复用已启用的 ECS 租单服务、账号允许范围和 `CATSCO_UPLOAD_STORAGE=zos` 的 `CATSCO_UPLOAD_ZOS_*` 配置。确认桶私有、输入前缀无公开读取/CDN 映射、配额和成本可控后，在服务端设置 `CATSCO_TASK_INPUTS=1`。无需给客户端任何 ZOS 密钥。部署期间保持清理器运行。
- `POST /api/task-inputs` 使用 Cats 用户 Bearer JWT，JSON 最大 512 KiB。`create` 传 `size` 与按顺序排列的 `digests`（每片小写十六进制 MD5 拼 SHA-256），返回 `id`、`expires`。后续传 `id`。`put` 加从 1 起的 `part`，返回最长 15 分钟、绑定长和 Content-MD5 的 UploadPart 授权；`status` 查已上传片或已完成对象；`complete` 由服务端分页 ListParts 核对顺序、尺寸、ETag，按 ETag 完成原生 multipart 并 HEAD 校验大小。传输的文件字节只走用户电脑 → ZOS → 指定机器。
- `pull` 每次传 `quote_id`、`machine_index` 和 `part`。服务端逐次检查当前用户、租单和机器状态，通过已有主机密钥校验的 SSH 通道将最长 3 分钟的签名 Range GET 交给固定程序的 stdin，有效期同时受租约与输入过期时间约束。机器校验 206、范围、长度及分片 SHA-256，最后原子改名。客户端没有下载 URL。请勿记录请求头、签名查询串或授权响应体。
- ZOS 需支持 HTTPS、S3 SigV4 签名请求头、multipart（分片 ETag 为 MD5）、Range、列举、HEAD、删除与中止未完成上传。用户电脑和 Linux 算力机均须能直达同一 ZOS endpoint；机器需有 Python 3 和 CA 证书。反向代理应允许控制请求体及单片处理时间（服务端最多 4 分钟；机器单片限 3 分钟）。慢链路、磁盘不足、鉴权过期、过早释放或不兼容的网关都可能导致失败。
- 服务端按用户 ID 和随机输入 ID 隔离，自创建起 7 天失效，不因续传延长。每账号最多 4 份清单（软限制，含未清理的会话；并发下需配合存储配额）。启动及每小时只扫描 `catsco-task-input/v1/` 下符合键格式的过期清单、数据和未合成 multipart。建议为该前缀配置兜底生命周期和旧版本清理。过期或清理不影响机器副本；机器副本由用户管理。

## 本地验证

```sh
go test ./server -run '^TestTaskInput' -count=1
python3 -B -m unittest -v scripts.task_input_test  # Linux，可用 WSL
```

使用本地 TLS 模拟 ZOS、模拟租单和小字节样本；GiB 级用例只验证元数据边界，不能用于推断实际吞吐量或厂商兼容性。
