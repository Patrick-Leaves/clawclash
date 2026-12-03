#!/usr/bin/env bash
# 从 Gitee 锁定一个提交并交给 deploy.js。生产目录不会直接执行 git pull。
set -Eeuo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0

REPO_URL="${CC_GITEE_REPO_URL:-https://gitee.com/patrickleaves/clawclash.git}"
SOURCE_DIR="${CC_GITEE_SOURCE_DIR:-/root/clawclash-gitee-source}"
APP_DIR="${CC_APP_DIR:-/www/wwwroot/clawclash}"
BACKUP_DIR="${CC_BACKUP_DIR:-/root/backup}"
TARGET_REF="origin/main"
LOCK_DIR=""
TMP_DIR=""
LOCK_OWNED=0

usage() {
  cat <<'EOF'
用法:
  bash scripts/deploy-from-gitee.sh
  bash scripts/deploy-from-gitee.sh --commit <提交号或引用>
  bash scripts/deploy-from-gitee.sh --help

默认从 Gitee origin/main 获取最新提交，生成提交对应的 ZIP，并调用 deploy.js
完成数据库/密钥备份、停服、覆盖、体检和失败回退。

可选环境变量:
  CC_GITEE_REPO_URL     Gitee 仓库地址
  CC_GITEE_SOURCE_DIR   代码镜像目录，默认 /root/clawclash-gitee-source
  CC_APP_DIR            生产应用目录，默认 /www/wwwroot/clawclash
  CC_BACKUP_DIR         备份目录，默认 /root/backup
  CC_GUIDE_MARKER       传给 deploy.js 的新版本指南标记
  CC_SKIP_BACKUP=1      仅本次跳过所有新备份和 ZIP 归档；失败不能自动回退
  CC_DRY_RUN=1          交给 deploy.js 的假目录演练模式
EOF
}

fail() {
  printf '【中止】%s\n' "$*" >&2
  exit 2
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [ "$LOCK_OWNED" -eq 1 ]; then
    rm -f -- "$LOCK_DIR/pid" 2>/dev/null || true
    rmdir -- "$LOCK_DIR" 2>/dev/null || true
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf -- "$TMP_DIR"
  fi
  exit "$status"
}

normalize_path() {
  local value="${1%/}"
  printf '%s' "${value//\\//}"
}

normalize_remote() {
  local value="${1%/}"
  if [[ "$value" == *"://"* || "$value" == *@*:* ]]; then
    printf '%s' "$value"
  else
    normalize_path "$value"
  fi
}

require_absolute_dir() {
  local name=$1 value=$2
  case "$value" in
    /|/[A-Za-z]:/) fail "$name 不能是系统根目录" ;;
    /*|[A-Za-z]:/*) ;;
    *) fail "$name 必须是明确的绝对目录: $value" ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --commit)
      [ "$#" -ge 2 ] || fail "--commit 后需要提交号或引用"
      TARGET_REF=$2
      shift 2
      ;;
    *)
      fail "未知参数: $1（使用 --help 查看用法）"
      ;;
  esac
done

case "$TARGET_REF" in
  ''|-*|*[!A-Za-z0-9._/-]*) fail "提交号或引用格式不安全: $TARGET_REF" ;;
esac

command -v git >/dev/null 2>&1 || fail "找不到 git 命令"
command -v unzip >/dev/null 2>&1 || fail "找不到 unzip 命令"
command -v node >/dev/null 2>&1 || fail "找不到 node 命令"

require_absolute_dir "代码镜像目录" "$SOURCE_DIR"
require_absolute_dir "生产应用目录" "$APP_DIR"
require_absolute_dir "备份目录" "$BACKUP_DIR"

[ -d "$APP_DIR" ] || fail "生产应用目录不存在: $APP_DIR"
[ ! -L "$APP_DIR" ] || fail "生产应用目录不能是链接: $APP_DIR"
[ ! -L "$SOURCE_DIR" ] || fail "代码镜像目录不能是链接: $SOURCE_DIR"

mkdir -p -- "$BACKUP_DIR"
[ ! -L "$BACKUP_DIR" ] || fail "备份目录不能是链接: $BACKUP_DIR"

case "$BACKUP_DIR/" in
  "$APP_DIR/"*) fail "备份目录必须位于生产应用目录之外" ;;
esac
case "$SOURCE_DIR/" in
  "$APP_DIR/"*) fail "代码镜像目录必须位于生产应用目录之外" ;;
esac

LOCK_DIR="$BACKUP_DIR/.deploy-from-gitee.lock"
if ! mkdir -- "$LOCK_DIR" 2>/dev/null; then
  fail "已有部署正在运行或上次异常退出留下了锁。确认无部署进程后再检查: $LOCK_DIR"
fi
LOCK_OWNED=1
printf '%s\n' "$$" > "$LOCK_DIR/pid"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ ! -e "$SOURCE_DIR" ]; then
  mkdir -p -- "$(dirname -- "$SOURCE_DIR")"
  printf '正在建立 Gitee 代码镜像: %s\n' "$SOURCE_DIR"
  git clone --branch main --single-branch -- "$REPO_URL" "$SOURCE_DIR" ||
    fail "Gitee 拉取失败，无法建立代码镜像"
elif [ ! -d "$SOURCE_DIR/.git" ]; then
  fail "代码镜像目录存在但不是 Git 仓库: $SOURCE_DIR"
fi

ACTUAL_REMOTE=$(git -C "$SOURCE_DIR" remote get-url origin 2>/dev/null) ||
  fail "代码镜像没有可读取的 origin 远程"
[ "$(normalize_remote "$ACTUAL_REMOTE")" = "$(normalize_remote "$REPO_URL")" ] ||
  fail "代码镜像 origin 不是已配置的 Gitee 仓库"

[ -z "$(git -C "$SOURCE_DIR" status --porcelain=v1 --untracked-files=normal)" ] ||
  fail "代码镜像工作区不干净，拒绝部署。请先人工检查: $SOURCE_DIR"

printf '正在从 Gitee 更新代码镜像…\n'
git -C "$SOURCE_DIR" fetch --prune origin main ||
  fail "Gitee 拉取失败，请检查服务器网络和仓库权限"
TARGET_SHA=$(git -C "$SOURCE_DIR" rev-parse --verify "${TARGET_REF}^{commit}" 2>/dev/null) ||
  fail "找不到提交号或引用: $TARGET_REF"
TARGET_SHORT=$(git -C "$SOURCE_DIR" rev-parse --short=7 "$TARGET_SHA")

git -C "$SOURCE_DIR" cat-file -e "$TARGET_SHA:deploy.js" 2>/dev/null ||
  fail "目标提交缺少 deploy.js"
git -C "$SOURCE_DIR" cat-file -e "$TARGET_SHA:server.js" 2>/dev/null ||
  fail "目标提交缺少 server.js"

TMP_DIR=$(mktemp -d "$BACKUP_DIR/.deploy-from-gitee.XXXXXX")
ZIP="$TMP_DIR/clawclash-deploy-$TARGET_SHORT.zip"

printf '部署提交: %s (%s)\n' "$TARGET_SHORT" "$TARGET_SHA"
git -C "$SOURCE_DIR" archive --format=zip --output="$ZIP" "$TARGET_SHA" ||
  fail "无法从目标提交生成部署 ZIP"
unzip -t "$ZIP" >/dev/null ||
  fail "生成的部署 ZIP 完整性检查失败"
unzip -q "$ZIP" deploy.js -d "$TMP_DIR" ||
  fail "无法从部署 ZIP 提取 deploy.js"

set +e
(
  cd -- "$APP_DIR"
  CC_APP_DIR="$APP_DIR" \
  CC_BACKUP_DIR="$BACKUP_DIR" \
  CC_DEPLOY_TARGET_SHA="$TARGET_SHA" \
    node "$TMP_DIR/deploy.js" "$ZIP"
)
DEPLOY_STATUS=$?
set -e

case "$DEPLOY_STATUS" in
  0) printf '一键部署完成，退出码 0。\n' ;;
  1) printf '部署失败，deploy.js 已自动回退，退出码 1。\n' >&2 ;;
  3) printf '部署与自动回退均失败，请保留现场并联系 Agent，退出码 3。\n' >&2 ;;
  4) printf '免备份部署失败，未自动回退，请保留现场并联系 Agent，退出码 4。\n' >&2 ;;
  *) printf '部署中止，退出码 %s。\n' "$DEPLOY_STATUS" >&2 ;;
esac
exit "$DEPLOY_STATUS"
