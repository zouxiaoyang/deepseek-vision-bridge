# DeepSeek Vision Bridge

> **⚠ 适用范围（Scope）**：本项目是 **DeepSeek Harness（DSH）** 的插件方案。
>
> - `plugins/` 中的插件**只能在 DSH 中运行**：依赖 DSH 的 `llm` / `tools` / `attachments` 服务与 `cordis.patch.yml` 注册机制。不适用于其他 Agent 框架，也不适用于 DeepSeek 官方 API 直连场景。
> - `standalone/vision-bridge.mjs` 是通用独立脚本，不依赖 DSH，可配合任何 OpenAI 兼容视觉端点使用（也可单独拿走）。
> - 所谓"给 DeepSeek 加读图能力"，是指在 **DSH 环境内**让纯文本主模型通过视觉模型桥接获得读图能力；DeepSeek 模型本身并未被修改。

给纯文本大模型（如 DeepSeek）加一双"眼睛"：本地图片 → 视觉模型（Kimi K2.6）识别 → 文字回填给主模型。

**English**: This project is a plugin solution for the **DeepSeek Harness (DSH)** agent framework. It gives text-only LLMs (e.g. DeepSeek) vision capability *inside DSH* by bridging local images to a vision model (Kimi K2.6) through an OpenAI-compatible API. The `plugins/` directory is DSH-only (depends on DSH's `llm`/`tools`/`attachments` services and the `cordis.patch.yml` registration mechanism); the `standalone/vision-bridge.mjs` script is generic and works with any OpenAI-compatible vision endpoint.

## 这是什么

DeepSeek 系列模型（如 deepseek-v4-flash）是纯文本模型，不接收图片输入。在 DSH 环境内，本项目提供两种方式让 DeepSeek 获得"读图"能力：

1. **DSH 插件**（`plugins/`）：在 DSH agent 中注册 `read_image_with_kimi` 工具；配合 `auto-vision` 插件后，用户在聊天里直接粘贴/上传图片，主模型请求发出前图片会被自动改写为识别文字——DeepSeek 主模型"看到"的是文字，聊天记录里图片照常显示。
2. **独立脚本**（`standalone/vision-bridge.mjs`）：不依赖 DSH，任何 OpenAI 兼容的视觉模型端点都能用，一行命令把图片变成文字。

## 工作原理

```
用户图片
   │  sips 预处理（macOS）：最长边缩到 1200px + 转 JPEG q90
   ▼
视觉模型（kimi-k2.6，OpenAI 兼容端点）
   │  输出：图片中的全部文字 / 内容描述
   ▼
纯文本主模型（deepseek-v4-flash）
   │  把识别文字当普通文本继续推理
   ▼
最终回答
```

**为什么需要预处理**：实测 2MB+ 带 EXIF 的扫描件会让视觉模型空返回，PNG 还容易超字节限制；缩放 + 转 JPEG 后识别稳定。

## 目录结构

```
.
├── install.sh            # 一键安装（DSH 插件，自动注册，幂等）
├── uninstall.sh          # 一键卸载
├── plugins/
│   ├── vision-tools.ts   # read_image_with_kimi 工具（DSH）
│   └── auto-vision.ts    # 聊天图片自动识别注入（DSH，可选）
├── examples/
│   └── cordis.patch.yml  # 手动注册示例（用 install.sh 则无需手动改）
├── standalone/
│   └── vision-bridge.mjs # 独立脚本（任意 OpenAI 兼容端点）
├── README.md
└── LICENSE
```

## 一键安装（DSH 用户）

```bash
# 方式一：直接从 GitHub 安装（无需 clone，一条命令）
curl -fsSL https://raw.githubusercontent.com/zouxiaoyang/deepseek-vision-bridge/main/install.sh | bash

# 方式二：clone 后本地安装（可先审阅代码）
git clone https://github.com/zouxiaoyang/deepseek-vision-bridge.git
cd deepseek-vision-bridge
./install.sh
```

脚本自动完成：

1. 把 `plugins/` 两个插件复制到 `~/.dsh/profiles/web/plugins/`
2. 把注册条目**幂等**合并进 `cordis.patch.yml`（重复执行不会重复注册，已有其他插件不受影响）
3. 检查视觉模型密钥与模型声明，缺失时给出提示
4. 提示重启 DSH 的命令

自定义视觉模型（默认 `opencode-go` / `kimi-k2.6`，与你的路由不同时）：

```bash
./install.sh --vision-provider <provider> --vision-model <model>
```

卸载：

```bash
cd deepseek-vision-bridge && ./uninstall.sh
```

> 安全提示：`curl | bash` 方式会直接执行远程脚本，介意的话请先用方式二 clone 审阅再安装。

## 快速开始

### 方案 A：DSH 插件（推荐，含自动识别）

1. 把 `plugins/` 下两个文件放进你的 DSH 插件目录（如 `~/.dsh/profiles/web/plugins/`）；
2. 参照 `examples/cordis.patch.yml` 把插件注册进 `cordis.patch.yml`；
3. 配置视觉模型 API key（环境变量 `OPENCODE_GO_API_KEY`，或把插件里的 `VISION` 常量改成你自己的 provider/model）；
4. 重启 DSH。

效果：

- **工具方式**：agent 需要看图时调用 `read_image_with_kimi <图片绝对路径>`；
- **自动方式**：聊天里直接发图，主模型自动"看到"图片内容（无需显式调用工具）。

### 方案 B：独立脚本

```bash
VISION_API_KEY=sk-xxx node standalone/vision-bridge.mjs 照片.jpg "这张图里有什么？"
```

输出图片中的文字/内容描述。可选环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `VISION_API_KEY` | 必填 | 视觉模型端点密钥 |
| `VISION_BASE_URL` | `https://opencode.ai/zen/go/v1` | OpenAI 兼容端点 |
| `VISION_MODEL` | `kimi-k2.6` | 视觉模型 ID |

## 配置

DSH 插件中主模型路由和视觉模型都在插件代码顶部以常量标注（`MAIN` / `VISION`），按你的端点修改即可：

- `plugins/auto-vision.ts`：`MAIN` = 主模型路由（默认 `opencode-go` / `deepseek-v4-flash`），`VISION` = 视觉模型（默认 `opencode-go` / `kimi-k2.6`）；
- `plugins/vision-tools.ts`：`VISION` 同上。

## 已知问题与技巧

- **空返回**：kimi-k2.6 偶发空返回（实测约半数概率），重试或换更简单的提示词即可（`auto-vision` 内置 2 次自动重试）。
- **避免强格式指令**：让视觉模型"逐字列出全部文字"比让它输出制表符分隔的结构化行更稳（对强格式指令它容易空返回）。
- **大图必须预处理**：走 sips 缩放 + 转 JPEG，否则空返回。
- **平台**：预处理依赖 macOS `sips`；其他平台可自行替换为 sharp / ImageMagick（`standalone` 在无 sips 时会直接发原图）。
- **安全**：所有密钥只从环境变量读取，本仓库不含任何凭据。

## 真实使用场景

- 护照/证件信息提取（MRZ 两行逐字符识别 + 交叉校验）
- 截图文字转写、表格识别
- 聊天中直接发图让 DeepSeek 回答图片问题

## License

MIT
