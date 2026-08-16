#!/usr/bin/env bash
# =============================================================================
# deepseek-vision-bridge 一键安装脚本（DSH 插件版）
#
# 用法：
#   # 方式 1：本地仓库（可先审阅代码）
#   ./install.sh
#   # 方式 2：直接从 GitHub 远程安装（无需 clone）
#   curl -fsSL https://raw.githubusercontent.com/zouxiaoyang/deepseek-vision-bridge/main/install.sh | bash
#
# 可选参数：
#   --vision-provider <provider>   视觉模型 provider（默认 opencode-go）
#   --vision-model <model>         视觉模型 ID（默认 kimi-k2.6）
#   -h, --help                     显示帮助
#
# 脚本做的事：
#   1. 把 plugins/ 下两个插件复制到 DSH 插件目录
#   2. 把注册条目幂等合并进 cordis.patch.yml（重复执行不会重复注册）
#   3. 检查视觉模型密钥与模型声明
#   4. 提示重启 DSH
#
# 环境变量：DSH_HOME 可覆盖 DSH 配置目录（默认 ~/.dsh），测试用。
# =============================================================================
set -euo pipefail

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

# ---------- 参数解析 ----------
VISION_PROVIDER=""
VISION_MODEL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --vision-provider) VISION_PROVIDER="${2:-}"; shift 2 ;;
    --vision-model) VISION_MODEL="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1"; usage; exit 1 ;;
  esac
done

# ---------- 定位插件源文件 ----------
# 本地模式：脚本所在目录含 plugins/；
# 远程模式（curl | bash 或仅下载了 install.sh）：从 GitHub 拉取到临时目录。
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /tmp)"
REMOTE_BASE="https://raw.githubusercontent.com/zouxiaoyang/deepseek-vision-bridge/main"
if [ ! -f "$SRC_DIR/plugins/vision-tools.ts" ]; then
  SRC_DIR="$(mktemp -d /tmp/dsvb-install.XXXXXX 2>/dev/null || mktemp -d)"
  trap 'rm -rf "$SRC_DIR"' EXIT
  echo "→ 未找到本地 plugins/，从 GitHub 下载插件文件 ..."
  mkdir -p "$SRC_DIR/plugins"
  curl -fsSL "$REMOTE_BASE/plugins/vision-tools.ts" -o "$SRC_DIR/plugins/vision-tools.ts"
  curl -fsSL "$REMOTE_BASE/plugins/auto-vision.ts" -o "$SRC_DIR/plugins/auto-vision.ts"
  echo "✓ 下载完成"
fi

# ---------- DSH 路径 ----------
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PLUGIN_DIR="$DSH_HOME/profiles/web/plugins"
PATCH_FILE="$DSH_HOME/profiles/web/cordis.patch.yml"
CRED_FILE="$DSH_HOME/.credentials.yaml"
SETTINGS_FILE="$DSH_HOME/settings.yaml"

echo "== deepseek-vision-bridge 安装 =="
echo "DSH 目录: $DSH_HOME"

if [ ! -d "$DSH_HOME" ]; then
  echo "✗ 未找到 DSH 目录 $DSH_HOME，请确认 DSH 已安装" >&2
  exit 1
fi

# ---------- 1. 复制插件 ----------
mkdir -p "$PLUGIN_DIR"
cp "$SRC_DIR/plugins/vision-tools.ts" "$PLUGIN_DIR/vision-tools.ts"
cp "$SRC_DIR/plugins/auto-vision.ts" "$PLUGIN_DIR/auto-vision.ts"
echo "✓ 插件已复制到 $PLUGIN_DIR"

# ---------- 2. 注册到 cordis.patch.yml（幂等） ----------
register_entry() {
  local id="$1"
  local path="$2"

  if grep -qE "^[[:space:]]*- id: ${id}[[:space:]]*$" "$PATCH_FILE" 2>/dev/null; then
    echo "✓ $id 已在 cordis.patch.yml 注册，跳过"
    return
  fi

  # 找插入点：insert 列表内最后一条 "- id:" 行；若列表为空则找 "- insert:" 行
  local line_num
  line_num="$(grep -nE '^[[:space:]]*- id:' "$PATCH_FILE" 2>/dev/null | tail -n 1 | cut -d: -f1 || true)"
  [ -z "$line_num" ] && line_num="$(grep -nE '^[[:space:]]*- insert:' "$PATCH_FILE" 2>/dev/null | tail -n 1 | cut -d: -f1 || true)"

  # 插入点要落在条目自身续行（name 等）之后，否则会把新条目插进旧条目中间
  if [ -n "$line_num" ]; then
    local next_is_continuation=1
    while [ "$next_is_continuation" = 1 ]; do
      if sed -n "$((line_num + 1))p" "$PATCH_FILE" | grep -qE '^[[:space:]]{6,}'; then
        line_num=$((line_num + 1))
      else
        next_is_continuation=0
      fi
    done
  fi

  if [ -n "$line_num" ]; then
    awk -v line="$line_num" \
        -v t1="    - id: $id" \
        -v t2="      name: '$path'" \
        'NR == line { print; print t1; print t2; next } { print }' \
        "$PATCH_FILE" > "$PATCH_FILE.tmp"
    mv "$PATCH_FILE.tmp" "$PATCH_FILE"
  elif [ -s "$PATCH_FILE" ]; then
    cat >> "$PATCH_FILE" <<EOF

- insert:
    - id: $id
      name: '$path'
EOF
  else
    cat > "$PATCH_FILE" <<EOF
# deepseek-vision-bridge 注册（由 install.sh 生成）
- insert:
    - id: $id
      name: '$path'
EOF
  fi
  echo "✓ 已注册 $id → cordis.patch.yml"
}

register_entry vision-tools "$PLUGIN_DIR/vision-tools.ts"
register_entry auto-vision "$PLUGIN_DIR/auto-vision.ts"

# ---------- 3. 视觉模型配置（可选参数替换） ----------
if [ -n "$VISION_PROVIDER" ] || [ -n "$VISION_MODEL" ]; then
  for f in "$PLUGIN_DIR/vision-tools.ts" "$PLUGIN_DIR/auto-vision.ts"; do
    [ -n "$VISION_PROVIDER" ] && perl -pi -e "s/provider: 'opencode-go'/provider: '$VISION_PROVIDER'/" "$f"
    [ -n "$VISION_MODEL" ] && perl -pi -e "s/model: 'kimi-k2.6'/model: '$VISION_MODEL'/" "$f"
  done
  echo "✓ 视觉模型已设为 ${VISION_PROVIDER:-opencode-go} / ${VISION_MODEL:-kimi-k2.6}"
fi

# ---------- 4. 环境检查 ----------
echo "-- 环境检查 --"
if [ -f "$CRED_FILE" ] && grep -q "OPENCODE_GO_API_KEY" "$CRED_FILE"; then
  echo "✓ 检测到视觉模型密钥 OPENCODE_GO_API_KEY"
else
  echo "⚠ 未检测到 OPENCODE_GO_API_KEY"
  echo "  请把密钥写入 ${CRED_FILE}（形如 OPENCODE_GO_API_KEY: sk-xxx），"
  echo "  或修改插件文件顶部 VISION 常量指向你自己的视觉端点。"
fi
if [ -f "$SETTINGS_FILE" ] && grep -q "kimi-k2.6" "$SETTINGS_FILE"; then
  echo "✓ settings.yaml 中已声明 kimi-k2.6 模型"
else
  echo "⚠ settings.yaml 中未找到 kimi-k2.6 模型声明"
  echo "  请确认你的视觉模型 ID（必要时安装时用 --vision-model 指定）"
fi

# ---------- 5. 完成提示 ----------
echo "=================================================="
echo "安装完成！重启 DSH 后生效："
if [ -x "$HOME/bin/dsh-web-restart" ]; then
  echo "  bash $HOME/bin/dsh-web-restart"
else
  echo "  重启你的 DSH 服务（如 launchctl kickstart -k gui/$(id -u)/com.xiaotuc.dsh-web）"
fi
echo
echo "验证：在聊天中直接发送一张图片，应自动出现 [用户发送的图片内容识别结果]；"
echo "      或让 agent 调用 read_image_with_kimi <图片绝对路径>"
echo "卸载：./uninstall.sh"
