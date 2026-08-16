#!/usr/bin/env bash
# =============================================================================
# deepseek-vision-bridge 卸载脚本（DSH 插件版）
#
# 用法：
#   ./uninstall.sh
#
# 做的事：
#   1. 从 cordis.patch.yml 移除 vision-tools / auto-vision 注册条目
#   2. 删除插件目录中的两个插件文件
#
# 环境变量：DSH_HOME 可覆盖 DSH 配置目录（默认 ~/.dsh），测试用。
# =============================================================================
set -euo pipefail

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PLUGIN_DIR="$DSH_HOME/profiles/web/plugins"
PATCH_FILE="$DSH_HOME/profiles/web/cordis.patch.yml"

echo "== 卸载 deepseek-vision-bridge =="

# ---------- 1. 移除注册条目（id 行 + 紧随的 name 行） ----------
remove_entry() {
  local id="$1"
  local line
  line="$(grep -nE "^[[:space:]]*- id: ${id}[[:space:]]*$" "$PATCH_FILE" 2>/dev/null | head -n 1 | cut -d: -f1 || true)"
  if [ -z "$line" ]; then
    echo "· $id 未注册，跳过"
    return
  fi
  local next
  next="$(sed -n "$((line + 1))p" "$PATCH_FILE" || true)"
  if echo "$next" | grep -qE '^[[:space:]]*name:'; then
    sed -i.bak "${line},$((line + 1))d" "$PATCH_FILE"
    rm -f "$PATCH_FILE.bak"
    echo "✓ 已移除 $id 注册条目"
  else
    echo "⚠ $id 注册条目格式异常，请手动检查 $PATCH_FILE" >&2
  fi
}

remove_entry vision-tools
remove_entry auto-vision

# ---------- 2. 删除插件文件 ----------
for f in vision-tools.ts auto-vision.ts; do
  if [ -f "$PLUGIN_DIR/$f" ]; then
    rm "$PLUGIN_DIR/$f"
    echo "✓ 已删除 $PLUGIN_DIR/$f"
  fi
done

echo "完成。重启 DSH 后插件彻底移除。"
