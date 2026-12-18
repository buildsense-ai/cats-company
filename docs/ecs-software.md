# ECS 软件库：发布和使用

`catsco_compute` 的 `mode=ecs` 复用现有租机账户权限。首次启用时，在 `CATSCOMPANY_ECS_RENTAL_CONFIG_FILE` 指向的 JSON 根对象中添加 `"software_manifest": "/etc/catsco/ecs-software.json"`，让服务只读挂载管理员维护的清单目录，再重启服务。省略该字段时不向工具添加动作、参数或提示。清单和私有软件桶只允许可信发布者写入，不能放在用户上传目录。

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
      "sha256": "1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad"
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

## Agent 调用

1. 租前先调用 `{"mode":"ecs","action":"software_catalog"}`，查看 `regions` 和 `packages`。这是配置目录，不是云上健康检查。预算要计入下载、解压、运行和回传时间，预留磁盘。镜像需有 Python 3、CA 证书及相应解包工具。
2. 按原流程报价、确认，待本人的机器 ready 后调用 `{"mode":"ecs","action":"software_fetch","quote_id":"ecs_…","machine_index":0,"software_id":"blender@4.5.18/linux-x64"}`。多机必传从 0 起的 `machine_index`。只允许未申请释放、未到期的已交付机器。地域未知或未配置返回 `compute_software_region_unavailable`，不跨地域、跨云或回退公网。不存在的版本返回 `compute_software_not_found`。
3. 成功返回 `path`、`bytes`、`sha256`、`reused` 等。只保存校验过的包，不自动执行。用 `exec` 在独立目录执行 `tar -xJf '<返回的 path>'`，再运行 `./blender-4.5.18-linux-x64/blender --version` 核实运行依赖。机器释放后缓存随之销毁。

服务端仅对清单中的单个对象签发短时 GET，签名有效期最多 119 秒，受租期限制。签名只经固定主机密钥校验的 SSH 标准输入传递，不进入命令、托管作业、回执或 MCP 结果。具备机器 root 权限的一方仍可观察本机进程内存，故该授权不包含长期密钥或其他对象权限。

每次同步调用最多 120 秒，租期剩余不足 5 秒拒绝启动。下载器直连 HTTPS，不跟随重定向，单次网络阻塞超时 15 秒，按 1 MiB 块流式校验。相同摘要并发下载互斥。断流后以原参数重新调用，校验已有前缀并通过 Range 续传；完整摘要不符删除临时包，校验通过才原子发布。复用时重新校验本地文件。`compute_software_fetch_failed` 时核实架构、磁盘、租期、内网可达性和对象权限，勿盲目重试。
