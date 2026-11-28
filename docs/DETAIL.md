# API 接入：图片与视频模型

把「出图 / 出视频」接进 DeepSeek Harness：在 **设置 → API 接入** 里配置供应商与模型，之后在输入框左侧的小图案里分别选图片模型和视频模型，agent 就会用对应模型调用 `media_generate`。

设置页只有三组：

1. **默认模型** —— 新会话没有单独选择时用它；
2. **ComfyUI** —— 右上角「添加模型」只加 ComfyUI 模型；把 ComfyUI 导出的工作流 JSON 交给它即可；
3. **供应商** —— 右上角「添加模型」填 OpenAI 兼容或自定义 HTTP 的接口与 API Key。

## ComfyUI：导入 JSON 就完成接入

点 ComfyUI 的「添加模型」会弹出对话框：

1. 先选 **图片 / 视频**；
2. **模型名称** 会从工作流里的模型文件自动识别（例如 `my-model-fp8.safetensors` → `My Model`），可以改；
3. 选这份 JSON 属于 **文生图**、**图像编辑 / 参考生图** 还是 **视频**；
4. 选择或拖入 ComfyUI「工作流 → 导出（API）」的 JSON（节点带 `class_type`），也可以用「粘贴」；
5. 同名模型会自动合并：先导入文生图、再导入图像编辑或视频，两次都填同一个模型名，就会变成一条带多个标志的模型。

模型列表里的标志：**图片 / 视频** 是产出类型，**文生图 / 图像编辑 / 文生视频** 表示这个模型导入了哪些工作流。点「编辑」可以替换其中一套工作流。

视频工作流按 ComfyUI 的输出节点识别：`SaveVideo`、`VHS_VideoCombine`、`SaveWebM` 等会被当成视频产物，生成结果保存为 `.mp4` / `.webm`。

## 工作流解析规则

保存时插件会重新解析工作流，自动识别：

- 正向 / 负向提示词入口：`CLIPTextEncode` 的 `text`、Qwen 系的 `prompt` + `negative_prompt`，以及 `ComfySwitchNode` 的 `on_false` 直连分支（并把 `switch` 固定为 `false`，避免提示词被工作流内置文案盖掉）；
- 提示词双模式：识别到改写分支（`on_true` 连到 `TextGenerate`）时，`media_generate` 可以传 `prompt_mode: "rewrite"` 先扩写再出图，默认 `direct`；
- 采样参数：`seed`（不传则随机）、`steps`、`cfg`、`denoise`、`sampler_name`、`scheduler`；
- 画幅：`ResolutionSelector` 的 `aspect_ratio` / `megapixels`，或 `EmptyLatentImage` 的 `width` / `height`；
- 参考图：每个 `LoadImage` 变成一个 `image_N` 参数，提交前自动上传到 ComfyUI；
- 输出：`SaveImage` / `PreviewImage` 记为图片，`SaveVideo` / `VHS_VideoCombine` / `SaveWebM` 记为视频。

导入时会显示解析到的参数数量、输出类型和缺失的节点类；「探测」显示 ComfyUI 版本、节点类数量、队列与显卡。

## 对话里选模型

输入框左侧是一个小图案按钮：点一下向上弹出选择面板，左边选**图片模型**、右边选**视频模型**，中间竖线分隔；每个会话各自记住这两个选择（存到 Host 的 `selections[会话] = { image, video }`）。`media_generate` 不传 `model` 时按媒体类型取用：有参考视频/音频或 `mode: "text2video"` 用视频选择，其余用图片选择；某一边没选时回落到设置里的默认模型（媒体类型对得上才用），再回落到该类型的第一个启用模型。生成结果写到当前会话工作区的 `api-plug-output/<任务ID>/`，`job.json` 里记录了实际生效的参数。

**让 AI 知道用户选了什么**：系统提示里有一个由本插件维护的段落（`systemPrompt.section`，name `dsh-api-plug`），按**当前会话**（取自 prompt 组装作用域的 Agent）写明「图片『…』（来源：用户在输入框选择 / 当前默认）；视频『…』」，并明确要求：调用 `media_generate` 默认不要传 `model`，只有用户明确要求换模型时才传。会话里改了选择，下一次组装就生效。如果 agent 仍然传了别的模型，工具结果（以及对话里的卡片）会多一行提示「用户在本会话选择的是 X，本次按你指定的 Y 执行」。

## 供应商：先从上游拉模型，再勾选加入

「供应商」组右上角「添加模型」会弹出对话框：

1. 选 **新建供应商** 或已有供应商，填基础地址、API Key（新建时选 OpenAI 兼容 / 自定义 HTTP）；
2. 点 **从上游获取模型**：插件按 `基础地址/v1/models`（已是 `/v1` 结尾就用 `/models`，再退到 `/models`）带上 API Key 读取模型列表，兼容 `{data:[{id}]}`、裸数组和 `{models:[...]}` 三种返回；
3. 列表里每个模型前有勾选框，右侧可以选 **图片 / 视频**；点 **全选** 一次勾上，再按「添加选中的 N 个模型」；
4. 也可以切到「手动填写」逐个配置：模型名、图片/视频、OpenAI 的模型 id 与尺寸，或自定义 HTTP 的请求模板与结果路径。

同一供应商的多个模型共享基础地址和 API Key；已存在的模型再次勾选会自动跳过。

### 供应商模型：只有「图片 / 视频」两种

供应商接进来的模型不区分文生图和图像编辑：**图片模型** 和 **视频模型** 两种即可，列表里也只显示这两个标志。生成时由你是否给了参考图决定走文生图还是改图：

- **OpenAI 兼容 · 图片**：默认 `POST /v1/images/generations`。带参考图时把图片放进同一个接口的 `image` 字段（火山方舟 / 豆包 Seedream 就是这么做的，单图传字符串、多图传数组）；对方若是真正的 OpenAI（不接受 `image`），会自动改走 multipart 的 `/v1/images/edits`。火山的调用会自动带 `watermark: false`，避免右下角「AI生成」水印。
- **OpenAI 兼容 · 视频**：`POST /v1/videos`，请求体带 `mode`、`size`（Agnes 用 `720P`）、`aspect_ratio`；**支持多模态参考**：
  - 不带素材 → `mode: "text"`，文生视频；
  - 带图 → 自动 `mode: "reference"`，图片放进 `images`（本地文件自动转 data URL，公开 http 链接原样传；Flash 最多 5 张、2.5 最多 8 张）；
  - `params.mode: "keyframe"` → 用 `first_frame` / `last_frame` 做首帧/尾帧控制（给 2 张图时自动一前一后）；
  - `videos` / `audios` → 参考视频/音频（仅 `agnes-video-2.5`；Flash 会先报错提示换模型）。参考视频最多 1 个、2–12 秒、<50MB，支持 `params.startSeconds` 起点与 `params.requireAudio`；参考音频最多 3 段、2–12 秒；单次请求素材总数 ≤12，提示词里用 `<Picture N>` / `<Video N>` / `<Audio N>` 指代。
  查询先试 `/v1/videos/{id}`，不成就退到 Agnes 的 `/agnesapi?video_id=…&model_name=…`；完成响应里有视频地址就直接下载，否则取 `/v1/videos/{id}/content`。
- **自定义 HTTP**：一个「图片接口」同时用于文生图和改图 —— 请求体模板里放 `{{prompt}}`、`{{image}}`（或 `{{image_1}}`…`{{image_4}}`），有参考图时占位符会替换成 data URL；结果路径如 `data.0.url`，支持 URL / base64 / `data:`，也支持「先提交拿任务 id、再轮询」。

基础地址填 API 根（如 `https://<你的供应商域名>/api/v3`）或直接粘完整接口地址（`…/images/generations`）都可以，插件会自己归一到根路径再拼端点。

模型列表里 **图片 / 视频** 是每个模型单独选的：在「添加模型」的列表里勾选时右侧就能选，编辑已有模型时在「产出类型」里改。

## 数据与安全

- 供应商、模型、工作流、每会话的选择存在 `plugin-data/dsh-api-plug/state.json`；设置页底部显示实际路径。
- API Key 只存在 Host，不会回传到浏览器（界面显示「已保存」）；留空保存会沿用旧值。
- `/api-plug` 路由只接受同源请求；另一个网站的跨站请求会被拒绝。
- 插件不修改 ComfyUI 安装目录，也不写 ComfyUI 的工作流文件；只调用 ComfyUI 的 HTTP 接口。

## 版本兼容

- 适配 **DSH 0.2.3-alpha.2**：
  - `webServer.register` 的路由新增 `auth` 策略且默认 `required`。浏览器页面自带登录 Cookie，插件的 `/api-plug/*` 调用不受影响；不带 Cookie 的脚本请求会得到 401（这是新版的预期行为，不是插件故障）。
  - 系统提示改为**增量章节**：插件停用/重载时用 `retirement` 文本明确撤回「用户选了 X」的旧指令，重新启用后自动重新下发；章节改为在 store 加载完成后再注册，避免应用刚启动时把「暂无模型」写进会话。
  - 客户端仍走 `window.__ModuleLoader__` 模块与 `settings.section` / `conversation.input.left` 槽位；`settings.section` 改成 `settings.section.view` Factory 渲染后注册方式不变。
- 适配 **DSH 0.2.2-rc.5**：语言快照改读 `active`（同时兼容旧版的 `id`）；弹窗改用原生 `<dialog>` 顶层渲染，不再依赖 `react-dom` portal，也不会和设置面板抢 z-index。
- 主题只使用 `--dsw-alias-*` token；0.2.2-rc.5 的 token 集合仍包含全部用到的项。
- 插件基于 Host 的 `webServer`、`tools`、`systemPrompt`、`workingDirectory` 与 Client 的 `slots`、`locale` 两个稳定接缝，未使用 0.2.2 改动的 context menu、Menu 定位、投影、schedule 等接口。

## 已知边界

- 参数识别是启发式的：结构差异很大的工作流可能漏识别，用 `media_generate` 的 `params.custom_inputs`（`"节点ID.输入名": 值`）兜底。
- OpenAI 兼容供应商只做图片；视频请用 ComfyUI 或自定义 HTTP。
- 首次运行某个大模型（冷加载）可能很慢：本机实测文生图约 15–25 秒，编辑工作流冷启动可到 3–5 分钟；生成超时默认 15 分钟，在 `comfy.timeoutMs` 里可调。
- 生成任务在 Host 进程内跟踪；DSH 重启后进行中的任务会中断（已完成的结果文件仍在工作区）。
- 局域网部署：`/api-plug` 默认只信任回环地址，其它主机名用 `DSH_API_PLUG_HOSTS`（逗号分隔）显式放行。
