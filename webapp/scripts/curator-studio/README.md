# 晴间自由策展本机预览

这个入口供开发和评审使用。它直接使用晴间的策展画布，带三件本地样例作品，不读线上账号、作品或审核数据，也没有线上发布入口。常规策展在正式站使用账号已有模型，依赖 creation-review 对展览样式的校验。请先更新审核服务再启用新版编辑器，旧草稿不需要迁移。

## 启动

使用 Node.js 22.12+ 和 npm，在仓库根目录运行以下命令。

```sh
cd webapp
npm ci
cd scripts/curator-studio
npm ci --prefix react-tools --ignore-scripts
node build.mjs
node server.mjs
```

打开 [今日色签](http://127.0.0.1:4270/?studio=react)，或从 [空白画布](http://127.0.0.1:4270/?studio=draft) 开始。修改代码后重新构建并重启。停止服务用 Ctrl+C。

## 验收

1. 在今日色签点「换一张」，检查色签和展品一起切换。点展品名打开详情。
2. 从「组件 → 导入 React 组件」粘贴下方示例，保持参数默认值。编译预览，点击几次，放入画布。保存后刷新，检查组件和版本仍在。组件内部临时状态会重置。
3. 可导入多文件 ZIP，包含入口、相对引用的源码、样式及图片。支持 CSS Modules、Tailwind、JSON 参数和具名导出。组件通过 items 收到展品摘要，调用 onWork(seq) 查看详情，onTicket(text) 生成凭证。
4. 导出展览网页，停止服务后单独打开 HTML，检查作品与组件可以继续交互。

```tsx
import { useState } from 'react';

export default function Counter() {
  const [count, set] = useState(0);
  return <button onClick={() => set(count + 1)}>点亮 {count} 盏灯</button>;
}
```

## 边界

- 编译、预览、草稿和导出无需模型。只有本机版的对话使用 AnyRouter。可选用环境变量 ANYROUTER_API_KEY 或在本机页面输入密钥，密钥只留在服务进程内。发送前请检查对话、画布描述、展览页面代码和作品摘要是否适合交给该平台。组件通过编号、类型和高度参与排版，不自动发送原始组件源码或参数。
- 服务仅绑定回环地址。不要把它代理到公网或作为多人服务。只导入可信组件。额外依赖需确认后通过 npm 下载，安装脚本关闭。预览隔离无法防止所有资源消耗。依赖特定框架、服务器或远程接口的组件可能无法运行。
- 草稿保存在当前浏览器。对外分享导出的 HTML 前检查内嵌的展品数据、组件程序、参数、素材及授权。不要在这些内容中放密钥。

## 测试

在本目录运行 `node --test studio-stream.check.mjs react-tools/compiler.check.mjs`。在 webapp 运行 `npm test -- src/widgets/editors/canvas` 和 `npm run build`。在 services/creation-review 运行 `python -B test_review.py -v`。
