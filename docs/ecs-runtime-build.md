# ECS：构建 Blender 无桌面运行时补充包

仅供可信发布者在独立、无租户数据的构建机执行。补充包配合**原封不动的官方主包**使用，不替换系统库，不安装软件，不上传对象，不修改发布清单。目标是 Ubuntu Server 22.04 / 24.04 x86_64 上的后台 Cycles CPU 渲染，不是桌面或显卡驱动发行版。

## 构建

建议 Ubuntu 24.04 x86_64，Python 3.12 标准库，系统自带可信 `ubuntu-keyring`、CA、`gpgv`、`dpkg`、`dpkg-deb`、`readelf`、GNU tar、xz、`unshare`，下载示例另用 curl。使用支持硬链接、允许执行的 Linux 本地文件系统，预留 4 GiB。构建需要 root 创建私有挂载、PID、网络命名空间和临时 chroot；不支持这些能力时终止，不跳过验证。只在可信发布环境运行，脚本、输入、输出目录和上级路径不得由其他用户写入。不向工具传入租户文件、第三方二进制、`.blend` 或自定义镜像地址。

在仓库根目录运行离线测试，再在上述独立构建机的 root shell 中运行构建命令：

```bash
python3 -B scripts/ecs_runtime_bundle_test.py -v
```

```bash
set -eu
umask 022
release=$(mktemp -d)
app=blender-4.5.18-linux-x64
curl --fail --proto '=https' --output "$release/$app.tar.xz" \
  "https://download.blender.org/release/Blender4.5/$app.tar.xz"
python3 -IB scripts/ecs_runtime_bundle.py "$release/$app.tar.xz" "$release/$app-runtime.tar.gz"
sha256sum "$release/$app-runtime.tar.gz"
tar -xOzf "$release/$app-runtime.tar.gz" metadata/manifest.json | python3 -m json.tool
```

也可从 `https://mirrors.nju.edu.cn/blender/release/Blender4.5/blender-4.5.18-linux-x64.tar.xz` 下载同一文件；构建命令可加 `--mirror nju`，仅将 Ubuntu 软件源从 `archive.ubuntu.com/ubuntu` 切换到 `mirrors.nju.edu.cn/ubuntu`。主包必须为 377791068 字节，SHA-256 `1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad`。脚本复核私有副本后才解压，原包根目录为 `blender-4.5.18-linux-x64/`，保留其内部相对符号链接。变更官方版本必须重新审查主包固定值、依赖和验收条件。

## 信任链与发布门槛

1. 按发行版读取 Ubuntu `main/binary-amd64` 的正式版、`-updates` 和 `-security`。用系统 Ubuntu archive keyring 和 `gpgv` 验证 `InRelease`，核对来源、套件、代号和更新索引日期（最多 7 天，容忍 1 小时时钟偏差）。只解析签名覆盖的内容，逐层校验 `Packages.xz` 和 `.deb` 的大小、SHA-256。用 `dpkg --compare-versions` 选择最高版本。只解包，不运行维护脚本。镜像同步中出现摘要不符时停止，稍后重新构建，不能跳过校验。
2. 用 `readelf` 从主程序、MaterialX GL 后端及显式动态加载入口递归跟踪 `DT_NEEDED`。优先使用 Blender 自带库；其余只接纳 SONAME 与允许清单匹配的 Jammy amd64 ELF。补齐 X11、XCB、xkbcommon、GLVND 的 GL/GLX/OpenGL/EGL/GLES 分发库；不从构建机拷贝库。未知依赖、越界链接或 SONAME 不符即失败。系统须提供 glibc、动态加载器、libgcc 和 libstdc++；不打包它们、Mesa 驱动或 CUDA/HIP/Level Zero 等厂商运行时。不保证 GUI、GPU、插件或所有可选 Python 模块可用。
3. 在两个新建的最小根文件系统内分别使用 Jammy / Noble 的 `libc6`、`libgcc-s1` 和 `libstdc++6`，不挂宿主库，不启用网络。降权到 UID/GID 65534，先要求直接执行 `blender --version` 因缺 `libX11.so.6` 返回 127；再解开候选包，仅向 Blender 设置 `LD_LIBRARY_PATH=/runtime/lib`，核验版本并用出厂场景执行 16×16、1 样本的 Cycles CPU 渲染，检查退出码、完成标记和 PNG 尺寸。任一验证失败或超时都不输出；全部通过后原子创建输出文件，不覆盖已有文件。
4. 输出是固定顺序、时间戳为零的 USTAR + gzip。只含 `lib/<SONAME>` 和 `metadata/<文件名>` 普通文件，文件名匹配 `[A-Za-z0-9][A-Za-z0-9._+-]{0,126}`，无目录、链接或扩展头；至多 256 个文件，每件 ≤64 MiB，合计 ≤256 MiB。`metadata/manifest.json` 的 `schema=1`；`sha256` 绑定**主包**，`libraries` 记录每个 SONAME 的 SHA-256，`providers` 映射到 `packages` 中的 Ubuntu 包、源包、套件、版本、架构、相对路径、字节数和 SHA-256。另附每包版权文件及 `base-files` 提供的 GPL/LGPL 正文。发布者仍须复核许可证、源码提供及再分发义务。

同一主包、依赖版本、索引选择及构建工具链下可重复构建比对；Ubuntu 更新后需重新记录**补充包**的大小和 SHA-256，使用新对象，不沿用旧摘要。发布前保留校验和渲染结果供审核，核实目标镜像的基础运行库与 CPU；未在真实云机上验证的场景不可视为已通过。完成后清理临时构建目录。

## 本地复验

先用受信发布清单中的两个摘要和长度核对主包与补充包。以下仅对已核验文件，在无特权用户的新目录执行，不将 `LD_LIBRARY_PATH` 导出到全局环境：

```bash
app=blender-4.5.18-linux-x64
mkdir runtime
tar -xJf "$app.tar.xz"
tar -xzf "$app-runtime.tar.gz" -C runtime
LD_LIBRARY_PATH="$PWD/runtime/lib" "./$app/blender" --version
```
