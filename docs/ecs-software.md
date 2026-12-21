# ECS 软件库：发布和使用

`catsco_compute` 的 `mode=ecs` 复用现有租机账户权限。手工预置时，在 `CATSCOMPANY_ECS_RENTAL_CONFIG_FILE` 指向的 JSON 根对象中添加 `"software_manifest": "/etc/catsco/ecs-software.json"`，让服务只读挂载管理员维护的清单目录，再重启服务。也可独立启用下文的 `software_hub`。两者均省略时不添加软件库动作和参数，仍提示通用环境准备策略。清单和私有软件桶只允许可信发布者写入，不能放在用户上传目录。

## 发布清单

首版可仅启用天翼华南 2，替换示例中的桶名。**每个已配置桶都应包含所有列出的对象**，内容一致。未开通或未验证的地域不填，不能用其他地域的桶代替。

```json
{
  "buckets": {
    "cn-huanan-02": "example-private-software-hn2"
  },
  "packages": [
    {
      "name": "blender",
      "version": "4.5.18",
      "platform": "linux-x64",
      "key": "software/blender/4.5.18/linux-x64/blender-4.5.18-linux-x64.tar.xz",
      "bytes": 377791068,
      "sha256": "1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad",
      "mirrors": [
        {"site":"nju", "path":"blender/release/Blender4.5/blender-4.5.18-linux-x64.tar.xz"},
        {"site":"aliyun", "path":"blender/release/Blender4.5/blender-4.5.18-linux-x64.tar.xz"},
        {"site":"tuna", "path":"blender/release/Blender4.5/blender-4.5.18-linux-x64.tar.xz"},
        {"site":"blender", "path":"release/Blender4.5/blender-4.5.18-linux-x64.tar.xz"}
      ]
    }
  ]
}
```

| buckets 键 | 机器判定 | 固定 HTTPS 内网地址 |
| --- | --- | --- |
| `cn-huanan-02` | 天翼资源池 `200000002530`，机器地域不能冲突 | `https://huanan-2-internal.zos.ctyun.cn/<bucket>/<key>` |
| `cn-hangzhou` | 阿里机器 `cloud.region=cn-hangzhou` | `https://<bucket>.oss-cn-hangzhou-internal.aliyuncs.com/<key>` |
| `cn-shanghai` | 阿里机器 `cloud.region=cn-shanghai` | `https://<bucket>.oss-cn-shanghai-internal.aliyuncs.com/<key>` |

服务端复用 `CATSCO_UPLOAD_ZOS_ACCESS_KEY_ID`、`CATSCO_UPLOAD_ZOS_SECRET_ACCESS_KEY`、可选 `CATSCO_UPLOAD_ZOS_SECURITY_TOKEN` 和阿里 `ALIYUN_ACCESS_KEY_ID`、`ALIYUN_ACCESS_KEY_SECRET`。只为对应身份增加独立私有软件桶 `software/` 前缀的 GetObject 权限。发布身份另行管理。清单不接受 URL、端点或密钥。调用者不能选择桶、对象键、地域或目标路径。

自动发布时先验证上游来源和摘要，按 `software/<name>/<version>/<platform>/<filename>` 上传不可变对象并核实字节数和 SHA-256，再向 `packages` 追加记录，原子替换各服务实例挂载目录中的清单文件。每次查询或拉取都重新读取，无需改代码或重启。回滚时原子恢复旧清单。添加 `ffmpeg`、`python` 等包沿用同样约定。

- 清单为单个 JSON 对象，最多 128 KiB，1–128 条，`name@version/platform` 唯一。名称和版本最多 48 字符，以小写字母或数字开头，允许小写字母、数字、点、下划线和连字符。平台为 `linux-x64` 或 `linux-arm64`。文件名同样规则但允许大写，最长 128 字符。
- 桶名 3–63 个小写字母、数字或连字符，首尾不能是连字符。对象 1 字节至 8 GiB，摘要为 64 位小写十六进制。清单不合法或签名配置缺失时软件库操作返回 `compute_software_unavailable`，不影响其他动作。
- `mirrors` 可省略，默认没有公网候选。只为可公开分发的同一版本、平台、字节数及官方摘要登记，最多四个不同站点。`site` 固定为 `nju`、`aliyun`、`tuna`、`ustc`、`blender`、`python` 或 `ffmpeg`（主机表见 `server/ecs_software_mirrors.go`）。`path` 是站内相对路径，最长 512 字节，每段遵循文件名规则，末段必须等于对象文件名，不允许 URL、查询串或跳转。
- 先部署支持新字段的服务，再原子更新清单。回滚服务前先恢复旧清单，旧服务会拒绝未知字段。无需在不支持内网库的地域新增虚假桶。

## Agent 调用

1. 租前先调用 `{"mode":"ecs","action":"software_catalog"}`，查看 `regions` 和 `packages`。这是配置目录，不是云上健康检查。预算要计入下载、解压、运行和回传时间，预留磁盘。镜像需有 Python 3、CA 证书及相应解包工具。
2. 按原流程报价、确认，待本人的机器 ready 后调用 `{"mode":"ecs","action":"software_fetch","quote_id":"ecs_…","machine_index":0,"software_id":"blender@4.5.18/linux-x64"}`。多机必传从 0 起的 `machine_index`。只允许未申请释放、未到期的已交付机器。地域未知或未配置返回 `compute_software_region_unavailable`，不跨地域、跨云或回退公网。不存在的版本返回 `compute_software_not_found`。
3. 成功返回 `path`、`bytes`、`sha256`、`reused` 等。有 `runtime_ready: true` 时直接调用 `executable`，不要另解主包。其余情况只保存校验过的包，不自动执行；用 `exec` 独立解包并先做依赖和启动检查。机器释放后缓存随之销毁。

### 受控运行环境（仅静态清单、同地域内网）

按 [构建与验证](ecs-runtime-build.md) 生成补充包。先部署支持本字段的服务，再将已验真、已获再分发许可的补充包私有上传到所有清单桶中主包所在目录的 `runtime-<补充包 SHA-256>.tar.gz`，逐桶完整回读、复核长度和摘要后，才可原子地在对应的 `packages[]` 项内增加 `"runtime":{"profile":"blender-cycles-v1","bytes":实际字节数,"sha256":"补充包的64位小写摘要"}`。回滚先撤销 `runtime` 字段，再回滚代码。原软件 ID、主包和取包参数不变。不要把未验证的动态包、租户目录或自定义命令纳入自动启动。

- 首个固定配置支持官方 Blender `x.y.z` 的 `blender-x.y.z-linux-x64.tar.xz`，仅验证 CPU 后台渲染。需要 Linux x86_64、glibc、Python 3 及 lzma、系统 `/bin/sh`，预留至少 4 GiB 可用空间。公网镜像和动态 ID 不接收依赖包授权，也不声明 `runtime_ready`。
- `software_catalog` 可见 `runtime` 的类型、大小和摘要。`software_fetch` 同时获取主包和补充包，两者分别加锁、复核 SHA-256。核对补充包与主包的版本、架构和摘要绑定，逐库验真，受限解压到租机私有目录。仅对启动进程设置 `LD_LIBRARY_PATH`，不安装系统包，不修改系统库。每次从校验过的包重新构建，运行加载器检查和出厂场景 16×16 Cycles CPU 测试；成功后才返回 `executable`。它不证明目标场景、分辨率、插件或 GPU 已验证。
- `reused`、`runtime_reused` 分别反映主包、补充包的缓存，`transfer_ms` 含两包下载与复核，`elapsed_ms` 为总准备时间。使用同一 10–120 秒调用预算并额外保留 30 秒退机窗口。错误码 `compute_software_runtime_{bundle,unpack,dependencies,probe}_failed` 分别表示补充包验证、解包、缺库/ABI、启动/渲染失败；超时返回 `compute_software_budget_exhausted`。不要提交正式作业或自动改走公网，按原授权止损。

### 默认内网模式（`software_source` 缺省或 `internal`）

服务端仅对清单中的主包和可选补充包分别签发单对象短时 GET，签名有效期最多 119 秒，受租期限制。签名只经固定主机密钥校验的 SSH 标准输入传递，不进入命令、托管作业、回执或 MCP 结果。具备机器 root 权限的一方仍可观察本机进程内存，故该授权不包含长期密钥或其他对象权限。

每次同步调用最多 120 秒，租期剩余不足 5 秒拒绝启动。下载器直连 HTTPS，不跟随重定向，单次网络阻塞超时 15 秒，按 1 MiB 块流式校验。相同摘要并发下载互斥。断流后以原参数重新调用，校验已有前缀并通过 Range 续传；完整摘要不符删除临时包，校验通过才原子发布。复用时重新校验本地文件。`compute_software_fetch_failed` 时核实架构、磁盘、租期、内网可达性和对象权限，勿盲目重试。

### 显式公网镜像模式（`software_source=mirrors`）

软件目录的 `regions` 永远只指内网库；`packages[].mirror_count` 是管理员登记数量，不是库存或测速结果。旧服务未返回此字段时不能假设支持。优先复用现有授权环境和同地域包。用户允许联网、该包有候选且机器具备公网或已知共享 NAT、带宽和出网预算时，才可按下例调用。携带明确机器编号，不能代替用户授权、自动开机或续租。离线任务和 Slurm 不使用此模式。

```json
{"mode":"ecs","action":"software_fetch","quote_id":"ecs_…","machine_index":0,"software_id":"blender@4.5.18/linux-x64","software_source":"mirrors","timeout_seconds":60}
```

- 两种模式均可指定 `timeout_seconds`（10–120 秒，默认 120）。镜像模式还受剩余租期减 30 秒限制，有效预算不足 10 秒不启动。Agent 应另留足解压、依赖核验、计算、归档和回传时间。镜像模式不签发私有授权，不跨云读私有桶；不使用环境代理、重定向、Cookie 或认证信息。
- 云机并行探测每个候选最多 128 KiB，严格核对 206、Content-Range、总长度和编码。分段 8 MiB，初始并发 2，单站最多 2、总计最多 4。约 5 秒无数据或持续低于 64 KiB/s 时降低并发，优先换健康源；单站瞬断最多两次失败，错误状态码或范围立即淘汰。DNS 和连接等仍受整个调用的硬超时约束。
- 同机同包再调用会按分段实际长度补齐缺口；内网与公网断点隔离，共享按摘要复核的成品缓存。分段与合成文件需预留约两倍包大小，另留解包空间。拼合时重读每个分段；坏摘要清除分段，不发布。成功返回 `software_source`（请求模式）、`elapsed_ms`（本次 SSH 总耗时）；未复用成品的镜像调用另返回 `mirror_sites`（尝试传输的站点代号，不含仅探测的源）、`mirror_retries`、`resumed_bytes`。这些是远端运行报告，不是计费依据。
- `compute_software_mirrors_unavailable`：未配置或该机器无合适网络。`compute_software_mirrors_exhausted`：本轮无可用镜像。`compute_software_budget_exhausted`：预算不足或到时，未确认新增进展，不盲目重试。`compute_software_partial_progress`：本次到时，下载器报告本轮写入了新分段数据（不计探测和旧断点），尚未通过整包校验。仅在剩余准备预算允许且预计能完成时，用原机、原包和原模式继续，按剩余时间调整时限；否则改用经授权预传的包或止损。`compute_software_integrity_failed`：不要执行，核对清单和上游。`compute_software_invalid_request`：核对字段，不要传 URL、路径或命令。

## 按需解析公开仓库（默认关闭）

先发布支持新字段的服务，再按需把以下对象合入租机配置。旧服务会拒绝未知字段；回滚先停定时任务、移除 `software_hub`，再回退二进制。未见对应工具 schema 时不要发送新参数。仅查询和公网取包时省略 `published_file` 与 `buckets`；已有静态清单可继续使用，两种库存独立。

```json
{
  "software_hub": {
    "state_dir": "/var/lib/software-hub/demand",
    "repositories": ["blender", "node", "pypi", "npm", "conda"],
    "published_file": "/var/lib/software-hub/inventory/published.json",
    "buckets": {"cn-huanan-02": "example-private-software-hn2"}
  }
}
```

租前或原机有效 ready 回执中，先查 `software_catalog.repositories`，再按实际目标平台查询。**查询会向公开仓库传递包名和版本**，仅允许获准公开的标识；不查私有依赖，不传 URL、路径、认证信息、租单号或安装命令。服务固定 HTTPS 元数据源及下载域名，不跟随重定向。每账号同时 1 次，全局 8 次，每次最多 15 秒。

```json
{"mode":"ecs","action":"software_resolve","software_repo":"pypi","software_name":"idna","software_version":"3.10","software_platform":"linux-x64","software_filename":"idna-3.10-py3-none-any.whl"}
```

- 仅 `linux-x64` / `linux-arm64`，具体以上游发布为准。`blender`、`node` 包名同仓库名，精确三段版本、官方 SHA-256 清单和 `.tar.xz`；`pypi` 支持 Linux 或通用 wheel 及源码包；`npm` 支持含 scope 的公开包，须 SHA-512 SRI；`conda` 限 conda-forge main 的非 broken Linux / noarch 构建。仅 npm、PyPI 允许 `latest`，结果立即锁到精确版本。无可信摘要、已撤回或不兼容时不猜测。
- `packages[]` 最多 64 个候选，单件最多 8 GiB。可指定精确 `software_filename` 缩小选择。核对来源、版本、ABI、文件名、字节数和 `sha256` 或 `sha512`，用返回的 `software_id` 调用原 `software_fetch`。ID 绑定文件内容及版本，不随镜像地址变化；锁定期 7 天，过期重新解析原精确版本并比对摘要。只有对应文件的 `regions` 表示已验证的内网覆盖；静态目录的顶层 `regions` 不适用于动态包。内网缺包不自动转公网。
- `from_inventory=true` 仅指临时网络故障、429 或服务端故障时从已验证库存恢复精确版本，不猜 `latest`，不接受同文件名多摘要冲突。404、撤回、TLS 认证失败或元数据异常不回退。`compute_software_resolve_busy` 不连续重试，`compute_software_resolve_unavailable` 检查版本、文件、平台和上游状态。
- 只取单个文件，不保证安装、运行、可信代码或依赖齐全。复杂依赖优先受信包管理器、锁文件和签名；验证实际设备、系统库、许可证及启动结果再提交任务。

## 独立热门缓存发布器

平台仅记录公开文件的解析锁、成败、耗时、复用次数和按文件加盐的租单摘要（每文件最多 128 条）。只有成功且非本地复用的传输按不同租单计热度，查询和失败不计；租客主机的报告只是需求信号，不能证明软件可信。状态按 256 个分片、每片 128 条设限，满时只清理超过 30 天未解析且未使用的记录。库存最多 4096 个文件。

在独立运行环境预建两个本地持久目录，挂载**目录**而非单文件（原子替换）。API 只写 demand、只读 inventory；发布器相反。每个目录只允许一个写进程，文件 0600、分片目录 0700；使用相同映射 UID 和相反的只读挂载，隔离运行环境、临时目录和凭据。先核实挂载、权限和备份，不用空目录覆盖丢失的状态。`published_file` 首次运行可不存在。配置文件同样只允许管理员维护。

示例发布策略（非生产授权）：

```json
{
  "state_dir": "/var/lib/software-hub/demand",
  "published_file": "/var/lib/software-hub/inventory/published.json",
  "buckets": {"cn-huanan-02": "example-private-software-hn2"},
  "approved_repositories": ["blender", "pypi"],
  "approved_packages": {"pypi": ["idna"]},
  "min_rentals": 3, "window_days": 7, "retain_days": 30,
  "max_copies_per_run": 6, "max_bytes_per_run": 4294967296,
  "max_stored_bytes": 53687091200,
  "prewarm": [{"repo":"blender","name":"blender","version":"4.5.18","platform":"linux-x64"}]
}
```

1. **解析不等于有权再分发**。单项目 blender、node 按仓库审批；多项目 pypi、npm、conda 还须列明获准项目名（PyPI 用规范化小写名），不逐版本登记。仅在许可覆盖拟同步版本、地域和分发方式时批准。撤销发布策略只停止新发布；要立即停发已有授权，应先从 API 移除相应仓库或桶并等待短授权失效。`prewarm` 仅接受解析唯一的文件，多个 ABI 须指定 `filename`。优先预热，再按窗口热度分配副本及字节预算。
2. 仅配置已验证的私有桶：天翼 `cn-huanan-02`，阿里 `cn-hangzhou`、`cn-shanghai`，与 API 配置逐项一致。阻止公开访问；先单独核验桶策略、匿名拒绝、短授权和同地域内网 Range。发布身份仅授权专属桶 `software/hub/` 前缀读写、分段上传及中止；仅启用回收时授予删除。配置桶生命周期清理未完成分段。发布器从独立秘密管理注入 `CATSCO_SOFTWARE_ZOS_ACCESS_KEY_ID`、`CATSCO_SOFTWARE_ZOS_SECRET_ACCESS_KEY` 或 `CATSCO_SOFTWARE_OSS_ACCESS_KEY_ID`、`CATSCO_SOFTWARE_OSS_ACCESS_KEY_SECRET`。不要把写凭据放进 API、租机、命令行或策略文件。
3. 仓库根目录执行 `go build -o software-sync ./server/cmd/software-sync`，安装到隔离发布环境。先运行 `software-sync -config /etc/software-hub/policy.json`：默认预演可读取公开预热元数据，不写库存、不打开云端目标。核对 `Planned`、`PlannedBytes`、`ByRegion` 和 `Deferred`，确认额度和费用后才加 `-apply`。`StoredBytes` 是登记已验证副本（含下架宽限期），`PendingBytes` 是待验预留，两者计入总上限，不是云账单。每次最长 1 小时，单次字节预算以目标副本计，不含独立下载、重试和回读流量。
4. 经批准后由外部调度，例如在专用发布用户的 crontab 配置 `17 */6 * * * /usr/bin/flock -n /var/lib/software-hub/inventory/sync.lock /usr/local/bin/software-sync -config /etc/software-hub/policy.json -apply`。手动执行也使用同一把锁。凭据由隔离运行环境注入；监控非零退出和 `Failed`。服务本身不会自动启用计划或写桶。
5. 发布器独立重查官方精确元数据、重新下载并验证全包，不读取租客文件。上传前原子登记待验，完整回读通过后才开放该地域。中断、上游替换或回读失败不会授予新副本；修复后重跑，仍热门或预热的文件只补缺失或未验地域。状态损坏先恢复备份并核实对象，不直接修改验真标志。仅显式 `-apply -prune` 可下架冷副本，至少 24 小时后再执行才删除；不触碰静态清单。回收前确认需求记录齐全，空需求目录、预热失败或桶名变化不会据此清空库存。
