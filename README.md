# dsh-api-plug

把**图片 / 视频模型**接进 [DeepSeek Harness](https://github.com/deepseek-ai)：在「设置 → API 接入」里配置供应商与模型，在输入框左侧分别选择图片模型和视频模型，agent 就能用 `media_generate` 直接出图、改图、出视频。

支持两类来源：

- **本地 ComfyUI**：直接导入 ComfyUI 导出的 API 工作流 JSON（文生图 / 图像编辑 / 视频），自动推断提示词、采样、画幅、参考图与输出；
- **供应商**：OpenAI 兼容接口或自定义 HTTP，图片模型带参考图时自动走改图路径，视频模型支持参考图 / 首帧尾帧 / 参考视频与音频。

> 当前版本 **1.6.0**，适配 DSH **0.2.3-alpha.2**。

## 功能

- **设置页三组**：默认模型、ComfyUI、供应商；模型统一显示「图片 / 视频」产出类型，ComfyUI 模型额外显示「文生图 / 图像编辑 / 文生视频」工作流标志。
- **ComfyUI 零代码接入**：选择或拖入工作流 JSON 即可，同名模型自动合并多套工作流；自动识别提示词入口、改写分支、采样参数、画幅、`LoadImage` 参考图与输出类型。
- **供应商拉取模型**：填基础地址 + API Key 后可从上游 `GET /models` 拉取列表，勾选后标记图片 / 视频；也支持手动填写与自定义 HTTP 模板。
- **对话内选择**：输入框左侧的小图案按钮向上展开，左列选图片模型、右列选视频模型，每个会话各自记忆；系统提示会把当前选择告诉 AI，并要求默认不传 `model`。
- **统一生成工具**：`media_generate`（文生图 / 改图 / 文生视频）与 `media_list_models`，结果落到当前会话工作区的 `api-plug-output/<任务ID>/`，`job.json` 记录实际生效参数。

## 安装

这是一个 DSH bundle 插件，Host 半侧注册 HTTP 路由与工具，Client 半侧注册设置页和输入框槽位。

1. 把本目录放到任意位置（或 `git clone` 本仓库）；
2. 在 DSH 里安装本地 bundle，target 指向本目录：

   ```text
   plugin_manager → action: install_bundle → target: <本目录绝对路径>
   ```

   已在 profile 中时，修改代码后用 `set_plugin`（先禁用再启用）重载 Host 半侧；
3. 刷新页面（F5）加载 Client 半侧（设置页、输入框模型选择器、弹窗）。

> `package.json` 的包名 `@local/dsh-api-plug` 是本地安装用的占位 scope；要发布到 npm 时改成你自己的包名，并同步 `cordis.patch.yml` 里的 `name`。

## 使用

1. 打开 **设置 → API 接入**；
2. **ComfyUI**：点「添加模型」，选图片 / 视频，导入 ComfyUI「工作流 → 导出（API）」的 JSON，选它属于文生图、图像编辑还是视频；同名模型会合并；
3. **供应商**：点「添加模型」，新建供应商（OpenAI 兼容 / 自定义 HTTP），填基础地址与 API Key，从上游拉取或手动添加模型；
4. 回到对话，点输入框左侧的小图案，分别选择图片模型与视频模型；
5. 直接说需求，agent 会调用 `media_generate`；不传 `model` 时按媒体类型使用你在输入框里的选择。

## 数据与安全

- 供应商、模型、工作流、每个会话的选择保存在 Host 的 `plugin-data/dsh-api-plug/state.json`（设定页底部会显示实际路径）；
- **API Key 只存在 Host**，不会回传到浏览器；界面只显示「已保存」，留空保存会沿用旧值；
- `/api-plug/*` 路由只接受同源请求；跨站请求会被拒绝；
- 插件不修改 ComfyUI 安装目录和工作流文件，只调用其 HTTP 接口；
- 本仓库**不包含** API Key、本机绝对路径、`state.json` 或生成产物。

## 测试

```bash
# 离线自测：需要一个包含 ComfyUI API 工作流 JSON 的目录
node test/selftest.mjs <ComfyUI 工作流目录>        # 或设置 COMFY_API_DIR

# 真机验证（需要运行中的 DSH 与 ComfyUI）
COMFY_AGENT_DIR=<含 Api/ 与 outputs/ 的目录> \
  node test/live-verify.mjs --base http://127.0.0.1:8080 [--dry]
```

## 目录结构

```
.
├─ index.js            # Host：store、/api-plug 路由、media_* 工具
├─ client.js           # Client：设置页、添加模型弹窗、输入框模型选择器
├─ lib/                # store / routes / generate / comfy / tools
├─ locale/             # 中英文案
├─ docs/DETAIL.md      # 实现细节、工作流解析规则、已知边界
├─ test/               # 离线自测与真机验证脚本
├─ cordis.patch.yml    # bundle 挂载声明
└─ package.json
```

## 兼容性

| DSH 版本 | 插件版本 | 说明 |
|---|---|---|
| 0.2.3-alpha.2 | 1.6.0 | 系统提示增量章节、路由认证、`retirement` 撤回文本 |
| 0.2.2-rc.5 | 1.1.0 ~ 1.5.0 | `<dialog>` 弹窗、语言快照 `active`、视频参考素材、输入框分栏选择 |

详细实现与边界见 [docs/DETAIL.md](docs/DETAIL.md)。
