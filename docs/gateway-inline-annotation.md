# Gateway 应用批注与多选区草稿

在任务侧栏打开应用，点击「批注」，再点选元素或拖框。「添加批注」只把当前选区放入输入栏，用户可以继续选择其他位置。只有点击输入栏的发送按钮或在输入栏按 Enter 才会提交。

## 交互与实际发送信息

- 单模式 `select`，kind 是机器字段（element/text/region），不向用户展示模式选择。SDK 的 click 与 >6px drag 区分 element/region；不声称支持触屏或自动理解 canvas 内容。
- 选区旁的评论框支持查看截图、取消和添加批注。Enter 换行，Ctrl/Cmd+Enter 添加当前批注或保存修改，Esc 退出。截图失败可以重试，或主动勾选「仅发送评论和定位，不含截图」。添加前不上传图片，也不向助手发消息。
- 一次最多暂存 20 条。点击卡片缩略图可以查看截图，编辑使用已有选区和截图。输入栏可填写共同要求，原聊天正文、回复对象和附件单独保留。
- 关闭、返回、刷新，或从聊天卡片和云文件菜单打开其他内容时，先确认是否放弃未发送的批注。选择「继续批注」会保留原应用和草稿。发送过程中暂时不能替换应用。
- 切换任务时，批注卡片和未保存的文字随仍在内存中的应用保留。返回后可继续编辑已有卡片。新批注的旧选区已失效，需要重新点选或框选，已输入的文字会带到新选区。
- SDK 报告 iframe viewport 归一化 rect；父页面用实际 iframe boundingRect 定位并 clamp 屏幕边缘。选区 parent outline 不拦截指针。无 bbox 时可在 iframe 内侧角落 fallback，select host 正常要求合法 bbox。
- 父页面滚动或调整大小时重新计算弹窗位置。添加前，应用页面或几何位置变化会使当前截图失效。同页滚动时保留输入，允许重新选择位置。添加后，每张卡片固定使用自己的页面、目标和截图，不再依赖正在选择的位置。
- 界面说明：发送评论、应用、页面、所选目标位置或文本，并默认附同一次捕获生成的两张 JPEG（带目标红框的应用可见视口、含 16 CSSpx 周边的选区裁图），每图不超过 2 MiB、每边不超过 2048。图片先由父页面上传，再以服务端校验的 full→crop `image` content blocks 发送；二进制不进入 `gateway_annotations` 或草稿 storage。只截图应用，不包含聊天或其他窗口，不上传完整 DOM。敏感控件在克隆中遮挡；跨域图片、背景、视频、嵌套内容或 WebGL 可能缺失，界面说明限制。

## 冻结 API 与原会话路由

使用既有 `api.sendArtifactAnnotations`，无新 endpoint。下例是明确选择仅发送评论和定位时的文本请求；默认带截图时还附 `content_blocks`（评论 text + full image + crop image），图片 schema 和上传校验见 [Gateway 标注协议](gateway-artifact-annotations.md)：

```json
{
  "open_ref": "<parent-only original binding>",
  "client_msg_id": "ga_<uuid>",
  "content": "这条评论本身",
  "gateway_annotations": {
    "contract_version": "catsco.gateway-annotations.v1",
    "agent_uid": 9,
    "app_id": "board",
    "page": {"path": "/board", "revision": "optional"},
    "annotations": [{
      "id": "selection-id",
      "kind": "element",
      "label": "SDK target label or empty",
      "body": "这条评论本身",
      "target": {"element_id":"submit-btn", "rect":{"x":0.2,"y":0.3,"width":0.1,"height":0.08},"coordinate_space":"viewport","viewport":{"width":800,"height":600,"scroll_x":0,"scroll_y":0}}
    }]
  }
}
```

同一应用、页面和版本的批注在一次确认后只提交一条消息。多处批注按添加顺序写入 `gateway_annotations.annotations`。每处意见保存在各自的 `body`，共同要求只写一次。未填写共同要求时，正文显示「应用标注 · N 处」。单处批注兼容原有正文格式。每次最多 20 处，标注文档最多 16 KiB，共同要求最多 2000 字。上传前还要检查包含图片引用和 JSON 转义的整条请求能否放入 64 KiB。

多处批注的图片必须用 `payload.annotation_id` 指向对应选区。任务侧栏每处可以不带图片，或携带一张完整截图和一张选区截图。独立应用评审也可以只交选区截图。上传结束后才提交整批。服务端检查图片的归属、格式、尺寸、重复引用和配对关系，按选区顺序写入编号，每组先完整图再选区图。任一处校验失败时整批不落库。旧版单处批注仍可省略图片上的选区 ID。发布时先更新服务端，再更新 Web，网关截图脚本无需变更。

开始上传或提交前检查登录、原会话、应用、打开凭证与有效期。切走时，已发出的上传如果成功，回执只保留在同一登录下仍有效的原草稿中。后续上传和提交暂停，回到原任务可继续发送。收到消息成功回执才移除这一批卡片。聊天记录中的多处截图默认折叠，展开后可以逐处核对意见和截图。历史上单独发送的消息保持原样。

文件、任务侧栏应用和独立应用预览共用批注限流处理。截图上传或消息提交收到 HTTP 429 时，按服务端提示等待后重试当前请求，每个请求最多重试 3 次，单次等待超过 10 秒则交由用户稍后继续。截图上传首次触发限流后，本批剩余图片按每 2 秒一张的速度上传。其他错误沿用原有处理。停止时保留未确认的草稿和共同要求。重试复用已上传的图片和同一请求的 `client_msg_id`，修改内容后分配新 ID。

`open_ref` 仅保存在父页面内存中。新批注按本次打开应用的凭证隔离，截图和凭证不写入浏览器存储，也不进入普通聊天草稿。旧版保存的标注仍可查看并清理，不能借用新打开的应用凭证发送。

关闭与 pending 请求仍由 server persistenceGate 决定：revoke先完成则未保存请求被拒绝，保存先完成则只在原 topic 成功。迟到响应不把批注写入另一个 composer。token refresh 即使同UID必须重新打开；restart/otherreplica同样 failclosed。无普通 send/WS fallback。

## 文件与分工

`cloud-artifacts-panel` 管理选区弹窗与截图，`messages-view` 绑定任务和输入栏，`use-sidebar-annotation-drafts` 管理任务草稿，两个入口统一使用 `application-annotation-batch` 发送整批。截图脚本由独立网关加载。修改 `webapp/public/catsco-annotations.js` 后需按[网关运行时说明](gateway-annotation-runtime.md)重新导出脚本和清单，并同步网关部署。

实际用户流程与本地 demo 见 [原会话绑定说明](gateway-open-binding.md)，真实 Go handlers 联调见 [服务端 fixture 说明](gateway-open-binding-server.md) 与 [截图 fixture](../server/testdata/README-artifact-screenshot-fixture.md)。UI mock demo 的 payload 记录不代表权限 E2E。核心浏览器验收使用实际 React → 真实 Gateway/Nginx capture → bound Go handlers 保存原 topic → deterministic bot 正常回执；不调用真实 LLM。
