# Gateway Artifact 标注 — 应用侧 SDK 与宿主桥接

> 负责范围：`webapp/src/gateway-annotations.js`（共享 normalizer + 宿主 bridge）、
> `webapp/public/catsco-annotations.js`（浏览器 SDK）、两者针对性测试。
> 宿主 UI 与端到端集成见 [gateway-artifact-annotations.md](gateway-artifact-annotations.md)；
> 服务端契约见 [gateway-annotation-backend.md](gateway-annotation-backend.md)。

## 1. 架构

gateway 应用运行在宿主页面的跨域 `<iframe>` 里。标注链路只有一跳 postMessage：

```
宿主页面 (CatsCo webapp)                      gateway 应用 iframe
──────────────────────────                    ─────────────────────────
createGatewayAnnotationHost(...)              <script src="/catsco-annotations.js">
  host.connect(binding)   ── connect.v1 ──▶   SDK 记录 session_id
                          ◀── ready.v1 ────   上报 capabilities + page
  host.setMode('element') ── mode.v1 ─────▶   进入显式选择态（overlay/监听）
                          ◀── target.v1 ───   用户完成一次选择（id/kind/label/target）
                          ◀── page.v1 ─────   SPA 导航 / revision 变化
  composer 添加评论 body → normalizeGatewayAnnotations → 消息 metadata.gateway_annotations

  host.reply(reply)         ── reply.v1 ─────▶   SDK 高亮 agent 指向的目标（element_id/selector/region）
                          ◀── reply-ack.v1 ──  目标是否解析成功（resolved/target-unresolved）
```

两个互不混淆的 contract：

| 常量 | 值 | 用途 |
| --- | --- | --- |
| `GATEWAY_ANNOTATIONS_CONTRACT` | `catsco.gateway-annotations.v1` | 消息 metadata（随正常消息发送、服务端持久化） |
| `GATEWAY_ANNOTATION_BRIDGE_CONTRACT` | `catsco.gateway-annotation-bridge.v1` | 宿主↔iframe 的 postMessage 协议 |

SDK **不**自行发消息/提交任务；标注只有在用户于 composer 明确添加并发送后，才以 metadata 附件进入消息与 agent 输入。

## 2. 宿主侧 API（`webapp/src/gateway-annotations.js`）

```js
import {
  GATEWAY_ANNOTATIONS_CONTRACT,        // 'catsco.gateway-annotations.v1'
  GATEWAY_ANNOTATION_BRIDGE_CONTRACT,  // 'catsco.gateway-annotation-bridge.v1'
  normalizeGatewayAnnotationSelection, // bridge 单条选择 → {id,kind,label,target} | null
  normalizeGatewayAnnotations,         // metadata 值 → canonical | null
  createGatewayAnnotationHost,         // 宿主桥
} from './gateway-annotations';
```

### normalizeGatewayAnnotationSelection(value)

单条标注/选择的 schema 门（SDK→host 的 `selection` 即此形状）。规则与
`server/gateway_annotations.go` 对齐；第三方集成可用的机器校验版本见
[schema/catsco.gateway-annotations.v1.json](schema/catsco.gateway-annotations.v1.json)
（JSON Schema 2020-12，近似表达——16KiB 总量与控制字符规则仍以 normalizer 为准）：

- 严格键集合；未知键/`__proto__` 类污染键 → `null`。
- `id` 必填，≤128 字符，无控制字符；`kind` ∈ `element|text|region`；`label` ≤256 字符（可空）。
- target 按 kind：element 需 `element_id` 或 `selector`，可带 `nearby_text`（≤256，freetext 规则）；text 需非空白 `text`；region 需 `rect` + `coordinate_space:'viewport'` + `viewport`。
- `rect` 视口归一化 0..1（允许 1e-6 浮点容差），零面积/越界拒绝；`viewport` 的 width/height >0、scroll ≥0、上限 2^20。
- 自由文本（`text/prefix/suffix/nearby_text/body`）≤2000/256/256/256/2000，允许换行与制表符（`\n`/`\r`/`\t`），其余控制字符拒绝——与 server freetext 规则一致；`element_id/selector` 等标识类拒绝一切控制字符。

### normalizeGatewayAnnotations(value)

完整 metadata 值的门（发送前与渲染历史消息时共用）。在单条规则之上：

- `contract_version` 必须等于 `GATEWAY_ANNOTATIONS_CONTRACT`；严格顶层键。
- `agent_uid` 正整数（≤2^53）；`app_id` 匹配 gateway 应用命名规则 `^[a-z][a-z0-9_-]{0,47}$`。
- `page.path` 以 `/` 开头，拒绝 `?`/`#`/控制字符，≤1024；`revision` 可选 ≤128（缺省不杜撰）。
- `annotations` 数组 ≤20 条、每条必须有非空白 `body`（≤2000）、id 唯一；数组可为空（等价“无标注”）。
- 整体 canonical JSON ≤16 KiB UTF-8。
- 返回 canonical 形状或 `null`；**失败即拒绝整份 metadata**（发送侧保留草稿，渲染侧视为无标注卡片）。

### createGatewayAnnotationHost({getBinding, onReady, onSelection, onPageChange, onUnavailable})

- `getBinding() -> {frame, url, agentUid, appId, signal} | null`：绑定由消费方（messages-view）持有；`frame` 是 iframe 元素、`url` 是帧当前 URL（精确 origin 的唯一来源）、`signal` 是可选 AbortSignal（abort 即撤销会话）。
- `host.connect(binding?)`：**每次显式 connect 都是新文档握手**——铸造全新 `session_id` + `request_id` 并发送 `connect.v1`，不复用旧 token；iframe onLoad 重载/重绑定必须再次 connect，旧会话全部在途状态立即作废（旧帧 replay 因 token 不符被拒）。post 到帧的**精确 origin**（由 `binding.url` 解析）。
- `host.setMode(mode) -> boolean`：`off|element|text|region`；无会话时先 lazy connect，再下发 `mode.v1`。ready 到达后会自动重发当前 mode。
- `host.handleWindowMessage(event)`：供消费方挂到 `window.addEventListener('message', ...)`。每条消息先对 `getBinding()` 现值复检（绑定消失/换帧/换 app → 撤销旧会话并拒收），再校验 `event.source === frame.contentWindow`、`event.origin === binding URL origin`、`contract_version`、`session_id`。任何一项不符直接忽略；`event.data` 里的身份字段一律不采信，app/agent 身份只来自 `getBinding`。
- `onReady({capabilities, page})`：仅接受**回显本次 connect `request_id`** 的 ready（旧 connect 的 ready 不能激活新会话）；重复 ready 不重复通知。capabilities 是 SDK 自报的 `element/text/region` 子集。
- `onSelection(selection, page)`：target 接受条件 = 已 ready、当前 mode 非且等于 selection.kind、kind ∈ ready capabilities、payload.page 与宿主当前 page 快照完全一致（path+revision）。漂移/缺失/非法 → `onUnavailable(binding, 'bad-page'|'page-drift'|'capability-mismatch')` 或静默丢弃，不把旧选择重新贴到新文档。
- `onPageChange(page)`：SDK 导航/`setRevision` 通知；**page 报告是完整快照替换**（revision 被丢弃就真的丢弃，不与旧值合并）。旧目标坐标语义随 page 变化失效——UI 应丢弃/标记旧草稿（`host.page` 暴露当前页）。
- `onUnavailable(binding, reason)`：`bad-capabilities`（session 同时撤销）、`bad-selection`/`bad-page`（协议违规，会话保留）、`rebind`/`binding-changed`/`binding-gone`（绑定变更/消失）、`deactivate`。
- `host.hasSession()` / `host.sessionToken` / `host.readyCapabilities()` / `host.page`：只读状态查询。
- `host.deactivate()`：撤销会话（帧内 SDK 保留 session token，但后续消息因无会话被忽略）。
- `host.dispose()`：永久失效（后续 connect/setMode 返回 false）。

## 3. 应用侧 SDK（`webapp/public/catsco-annotations.js`）

当前 gateway 自动注入、allowlist bootstrap、singleton、canonical export 与新版单按钮 `select` 模式见 [gateway-annotation-runtime.md](gateway-annotation-runtime.md)。新版 inline 批注由父页面在选区旁弹出评论，添加到输入栏后由用户统一确认发送，整批只调用一次 bound annotations API；下文 composer 发送描述为历史兼容路径。`select` 保留机器 kind `element/text/region`，host 接受声明 capability 且要求合法 viewport bbox；旧 explicit modes 继续兼容。SDK 的 iframe Escape 通过现有 mode.v1 通知退出，宿主可订阅 `onModeChange` 同步按钮状态。

普通 `<script>`（非 module），暴露 `window.CatsCoAnnotations`：

```html
<script src="/catsco-annotations.js"></script>
<script>
  window.CatsCoAnnotations.create({
    parentOrigin: 'https://app.catsco.cc',   // 必填，精确 origin；'*' 与缺失直接拒绝创建
    revision: 'r7',                           // 可选，应用内容版本
    getElementId: (el) => el.dataset.appId,   // 可选，稳定 app element id 来源
  });
</script>
```

返回 `{ dispose(), setRevision(next), mode(), proposeCompose(text) }`（`setRevision` 在 page 实际变化时走与导航相同的文档失效路径：清空 hover/拖拽/选区态并重挂 mode 提示，旧 revision 下的拖拽不得以新 revision 发布；未变化时仅上报 page）：

- 自动响应宿主 `connect.v1`（校验 `event.origin === parentOrigin` 且 `event.source === window.parent`），回 `ready.v1`；每次新 connect 重绑到最新 session。
- `mode.v1` 切换显式选择态；`off` 完全恢复普通页面交互（overlay 移除、拦截监听不消费事件）。
- 选择捕获：
  - **element**：hover 高亮（真实 getBoundingClientRect），点击上报 `element_id`（优先 `getElementId` 回调 → `data-catsco-annotation-id` → DOM `id`）+ CSS selector（id 锚定、验证过的属性锚定，或 ≤6 层**同 tag** nth-of-type 链，≤512，含 rect/viewport 证据）。每段锚点与最终 selector 都以 `document.querySelector(selector) === 元素` 验证——转义/截断导致指向其他元素时丢弃该锚点或整条 selector（`element_id` 仍是锚），**绝不发布无法 match 的 selector**。`label` 是元素的可读描述（如 `button "导出报表"`、`link "Docs"`、`image "季度图表"`），按 aria-label/可见文本/placeholder/alt/role/id 回退生成，跨域 agent 无法访问应用 DOM 时仍知道指向了什么。target 另携带 `nearby_text` 证据：元素自身文本 + 前后相邻兄弟的短引文（各≤40），总长 ≤256，是上下文证据而非锚点。文本收集走深遍历，敏感子树整体剪枝（`isSensitiveSubtreeRoot` 命中的节点连同其后代都不读文本），因此嵌套在目标或兄弟内部的 `data-catsco-annotation-sensitive`/密码框内容不会泄漏；`label`/`link` 标签同样规则，且 `link` 的 href 只保留 origin+pathname（query/fragment 可能携带 token）。
  - **text**：mouseup 时读取 `window.getSelection()`，上报 `text`（≤2000）+ `prefix/suffix`（≤256）+ rect 证据；发送后清除选区。**整段 Range 覆盖检查**：start/end 容器、共同祖先及 Range 实际触及的每个元素（`Range.intersectsNode`）只要任一落入敏感 subtree 即整段拒绝（fail-closed；遍历超 500 节点预算同样拒绝）。
  - **region**：拖拽框选，释放点以 mouseup 事件自身坐标为准（不依赖最后一次 mousemove），两端坐标先 clamp 进 viewport 再做 <6px 误触判定与归一化；上报归一化 `rect` + `coordinate_space:'viewport'` + `viewport` 证据。
- **rect 视口交集**：element/text 的辅助 rect 一律先取 DOMRect 与 iframe viewport 的交集再归一化（部分可见大元素/文本选择产生 `x+w≤1` 的合法 rect）；交集为空（完全不可见）时省略 rect/coordinate_space/viewport，仅保留 element/text anchor；region 选择发生在 viewport 内，始终为有效正面积。
- **敏感控件排除**：`input[type=password|hidden|email|tel|number|search|file|date…]`、名字/id 命中 `password|token|secret|api-key|card|cvv|otp…` 的输入控件、contenteditable 区域、以及标了 `data-catsco-annotation-sensitive` 的子树——既不作为标注目标，也不读取任何 `.value`（SDK 从不读输入值）。
- **导航失效**：`history.pushState/replaceState` 在模块级**只 patch 一次**，由共享 dispatcher 把导航广播给所有存活实例（每个实例 dispose 只注销自己，任意 dispose 顺序下存活实例仍收到通知；最后一个实例 dispose 才恢复原生方法）。同时 `popstate`/`hashchange` → 清空拖拽/悬停态并上报 `page.v1`；宿主据此使旧页面草稿失效，旧目标不会静默贴到新文档。`pagehide` 清理 overlay。
- `dispose()`：移除全部监听与 overlay、注销 dispatcher、（最后一个实例时）还原 `history` 方法；之后不再响应 connect。多实例共用同一 document 是受支持场景，但建议应用只创建一个实例。

## 4. 发送路径（宿主 UI 组装 metadata）

SDK 上报的 selection **没有 body**（评论由宿主 composer 填写）。发送时宿主把
`{id, kind, label, body, target}` 组装进 `metadata.gateway_annotations` 并调用
`normalizeGatewayAnnotations` 校验；通过后随正常消息发出（HTTP/WS 同一路径，
服务端按 `docs/gateway-annotation-backend.md` 授权并 canonical 落库）。

### 4.1 compose 通道（应用主动注入一段文本）

标注是「用户在应用里选中 → 附到消息上」；compose 是反方向：「应用交出一段自由文本 → 直接进入会话」。
两者共用同一条宿主桥（同一 contract、同一 session token、同一 origin/source 校验），只多一个消息类型。

应用侧：

```js
const host = window.CatsCoAnnotations.create({ parentOrigin, onComposeAck: ({ accepted, reason }) => {} });
host.proposeCompose({ text: '帮我把这份周报改成给客户看的版本\n\n产出：/opt/app/deliverables/weekly.xlsx' });
host.proposeCompose('直接传字符串也可以');
```

- **只有一个业务字段 `text`**：没有模板、没有 files 数组、不做 trim（原样传递）。空字符串或全空白在 SDK 侧本地拒绝并返回 `false`。
- **不自设长度上限**：SDK 与宿主都不额外加码，避免误伤正常长文本。这条路径**没有应用层长度校验**：宿主经 `api.sendMessage` 走 REST（`POST /api/messages/send`），服务端 `normalizeMessageRequest` 只校验正文非空；外层边界是 nginx 的 `client_max_body_size`，存储侧是 Postgres `TEXT`。WS 的 64 KiB 帧上限与此无关 —— 这条路不发 WS。
- 返回 `false` 只表示「没能交出去」（未连接 / 载荷不合法）；真正结果通过 `onComposeAck` 异步回来：`{ accepted, reason }`。
- **回执不含会话 id**：应用在跨域 iframe 里没有平台 API 访问能力，拿到会话 id 也无从使用，所以成功/失败就是全部契约。
- 信封的 `contract_version` 复用 `catsco.gateway-annotation-bridge.v1`（宿主先校验信封再看 type，另起一个 contract 名会让消息被静默丢弃）。

宿主侧：`createGatewayAnnotationHost({ ..., onCompose(text, binding) })`。回调收到文本与该绑定的身份
（`appId` / `agentUid`），返回 `{ ok, reason }` 或 Promise。宿主据此决定发到哪个会话并发送：

- **注入目标永远是「该应用所属 bot 的会话」**，因为应用引用的文件在那个 bot 的机器上，只有它能读到。
- 当前会话就是这个 bot → 直接发；否则先 `api.openAgent(ownerUid)` 建会话、切过去再发。
- 失败原因（`agent_forbidden` / `not_logged_in` / `open_failed` / `send_failed`）原样回给应用，宿主同时给出用户可见提示。
- 消息带来源标记 `metadata: { app_id, agent_uid }`，供后续回溯「这条是哪个应用注入的」。
- 宿主 handle 上也暴露 `host.compose(text)` 供程序化调用。

## 4.2 agent 反向批注（reply.v1）

标注是「用户在应用里指出 → agent 处理」；reply 是反方向：「agent 在应用页面上指出 → 用户看到」。
agent 在回复消息里附加 `metadata.gateway_annotation_reply`（contract `catsco.gateway-annotation-reply.v1`）：

```json
{
  "contract_version": "catsco.gateway-annotation-reply.v1",
  "app_id": "board",
  "target": { "element_id": "submit-btn" },
  "note": "改这里"
}
```

- `target`：`element_id`（优先 `document.getElementById` 精确匹配 → `data-catsco-annotation-id` 精确比对）或 `selector`，两者都解析失败时回退 `rect` + `coordinate_space:'viewport'` 区域；`note` ≤256。
- 客户端 `normalizeGatewayAnnotationReply` 与 schema 门同源（strict keys、控制字符、几何边界）。webapp 在消息接收路径转发给 `host.reply(reply, fromUid)`；**发送者必须是当前绑定的 Agent**（`fromUid === binding.agentUid`），`app_id` 必须与当前绑定一致，且要求握手 ready——任何其他成员（人或另一 bot）的同名 metadata 与帧还没起来时的过期提示一律丢弃不重放。
- 服务端入口同样把关：`gateway_annotation_reply` 只有话题自身 Agent 且 `app_id` 属于该 Agent 的 owner 时才保留，伪造/越权/歧义（多 bot 群）一律静默剥离——消息本身不受影响。
- SDK 渲染被动高亮（`.catsco-annotation-reply`，天蓝色区别于用户标注的靛蓝 + 可选 note 气泡），`pointer-events:none`、30s 自灭、最多并存 4 个；导航/revision/重连/dispose 一律清空。SDK 回 `reply-ack.v1`（`resolved` + `reason`），宿主透传给 `onReplyAck` 供调用方观察。

## 5. 测试

| 文件 | 覆盖 |
| --- | --- |
| `webapp/src/gateway-annotations.test.js`（27 用例） | selection/metadata schema 矩阵（kind 语义、rect/viewport 边界、控制字符、原型污染、16KiB、id 唯一）；host connect/setMode/ready 去重、错 frame/origin/contract/stale session 拒绝、bad-capabilities 撤销、binding 变更失效、AbortSignal、deactivate/dispose。 |
| `webapp/src/gateway-annotation-sdk.test.js`（17 用例） | parentOrigin 校验、connect→ready、错 origin/source/contract 忽略、session 重绑、mode 生效、element 捕获与敏感控件排除、region 归一化坐标、text 捕获与敏感子树、pushState/popstate 页面通知、dispose、普通点击不拦截。 |
| 互操作用例 | 真实 host bridge ↔ 真实 SDK 脚本走完整 connect→ready→mode→target 回环（origin/session 逐跳校验）。 |

运行（复用主仓 node_modules，未安装任何依赖）：

```bash
cd webapp && ./node_modules/.bin/vitest run src/gateway-annotations.test.js src/gateway-annotation-sdk.test.js
# Test Files 2 passed, Tests 44 passed
```

## 6. 边界与已知限制

- SDK 的 hover/region 坐标是**viewport 归一化证据**，不是跨版本稳定锚点；跨 revision 重放由宿主 UI 决定（本模块只提供 page/revision 变更信号）。
- text 捕获依赖 mouseup（键盘/双击选词路径不覆盖，属首版取舍）。
- jsdom 无法跨 window postMessage，互操作测试用 source/origin 忠实回放；真实跨域行为（origin 为字符串比较、`event.source` 为 WindowProxy）语义一致，浏览器端到端由集成负责人跑。
- 不涉及旧 registry/publish_version；gateway-only 应用无需任何 registry 记录即可接入。
