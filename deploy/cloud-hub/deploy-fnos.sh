#!/usr/bin/env bash
# 砚田 24 小时云端中枢 · 飞牛 fnOS 一键部署（仅 yanfield 容器 + Tailscale HTTPS 反代，不启 Caddy）
#
# 幂等：可反复执行。首次生成 .env（48 位十六进制访问令牌）并建 ./data；
# 之后只在需要时重建镜像、回填 CORS 白名单、更新备份定时任务。
#
# 用法：
#   ./deploy-fnos.sh              全流程（构建 → 启动 → tailscale serve → 回填 CORS → 校验 → 热备）
#   ./deploy-fnos.sh --no-ts      跳过 Tailscale，只跑容器与本机校验
#   ./deploy-fnos.sh --skip-build 不重建镜像，只重载配置

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$HERE/docker-compose.fnos.yml"
ENV_FILE="$HERE/.env"
DATA_DIR="$HERE/data"
BACKUP_DIR="$DATA_DIR/backups"
PORT=4780
NATIVE_ORIGINS="capacitor://localhost,https://localhost,http://localhost"
IMAGE="yanfield-cloud-hub:fnos"
CRON_MARK="# yanfield-daily-backup"

RUN_TS=1
DO_BUILD=1
for arg in "$@"; do
  case "$arg" in
    --no-ts) RUN_TS=0 ;;
    --skip-build) DO_BUILD=0 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "[error] 未知参数：$arg" >&2; exit 2 ;;
  esac
done

log()  { printf '\n==> %s\n' "$*"; }
warn() { printf '\n[warn] %s\n' "$*" >&2; }
die()  { printf '\n[error] %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "缺少 curl，请先安装。"
[[ -f "$COMPOSE_FILE" ]] || die "找不到 $COMPOSE_FILE"

# ---------- 1) Docker 可用性（允许 sudo -n 兜底） ----------
DOCKER=""
DOCKER_IS_ROOT=0
if docker info >/dev/null 2>&1; then
  DOCKER="docker"
elif sudo -n docker info >/dev/null 2>&1; then
  DOCKER="sudo -n docker"
  DOCKER_IS_ROOT=1
  warn "当前用户不在 docker 组，改用 sudo -n docker。建议：sudo usermod -aG docker $(id -un) 后重新登录。"
else
  die "无法访问 Docker（既不能直连，也不能 sudo -n）。请先加入 docker 组或改用有权限的账号。"
fi

dc() {
  if $DOCKER compose version >/dev/null 2>&1; then
    $DOCKER compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
  else
    die "既没有 docker compose 插件，也没有 docker-compose。"
  fi
}

# ---------- 2) .env（首次生成 48 位令牌；绝不入库） ----------
if [[ ! -f "$ENV_FILE" ]]; then
  log "生成 $ENV_FILE（首次部署）"
  TOKEN="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  [[ ${#TOKEN} -eq 48 ]] || die "令牌生成异常（期望 48 位，实际 ${#TOKEN} 位）"
  umask 177
  {
    echo "YANFIELD_ACCESS_TOKEN=$TOKEN"
    echo "YANFIELD_CORS_ORIGINS=$NATIVE_ORIGINS"
  } > "$ENV_FILE"
  umask 022
  echo "    令牌已生成（48 位十六进制），查看命令见本次输出末尾。"
else
  log "$ENV_FILE 已存在，保留现有令牌（幂等）"
  grep -q "^YANFIELD_ACCESS_TOKEN=" "$ENV_FILE" || die "$ENV_FILE 缺少 YANFIELD_ACCESS_TOKEN"
fi
chmod 600 "$ENV_FILE"
grep -q "^YANFIELD_CORS_ORIGINS=" "$ENV_FILE" || echo "YANFIELD_CORS_ORIGINS=$NATIVE_ORIGINS" >> "$ENV_FILE"

TOKEN="$(sed -n 's/^YANFIELD_ACCESS_TOKEN=//p' "$ENV_FILE" | head -n1)"
[[ ${#TOKEN} -ge 16 ]] || die "访问令牌不足 16 位，服务端会 Fail-Closed 拒绝启动。"

# ---------- 3) 数据目录 ----------
log "准备数据目录 $DATA_DIR"
mkdir -p "$DATA_DIR" "$BACKUP_DIR"

# ---------- 4) 构建镜像 ----------
if [[ $DO_BUILD -eq 1 ]]; then
  log "构建镜像（首次约数分钟：容器内 npm ci + 前端构建）"
  dc build
fi

# ---------- 5) 实测容器内非 root 用户 UID/GID，再对齐 ./data 属主 ----------
log "实测镜像内运行用户（Dockerfile 的 USER node）"
RUN_AS="$($DOCKER run --rm --entrypoint id "$IMAGE" 2>/dev/null || true)"
RUN_UID="$(printf %s "$RUN_AS" | sed -n 's/^uid=\([0-9]*\).*/\1/p')"
RUN_GID="$(printf %s "$RUN_AS" | sed -n 's/.*gid=\([0-9]*\).*/\1/p')"
[[ -n "$RUN_UID" && -n "$RUN_GID" ]] || die "取不到容器运行用户的 UID/GID（输出：${RUN_AS:-空}）"
echo "    容器运行用户：$RUN_AS"
# 只比 UID：Linux 的写权限由「属主位 + 进程 euid」决定，属组位只影响非属主；
# 所以 fnOS 常见 uid=1000/gid=1001(Users) 与容器 1000:1000 的 GID 差异不影响可写性，
# 此时绝不调用 sudo chown（避免被密码提示卡住）。
if [[ "$(id -u)" == "$RUN_UID" ]]; then
  echo "    当前用户 uid=$RUN_UID 与容器运行用户一致，跳过 chown（gid 差异不影响：属主位决定写权限）"
elif [[ "$(id -u)" == "0" ]]; then
  chown -R "$RUN_UID:$RUN_GID" "$DATA_DIR"
  echo "    已把 $DATA_DIR 属主改为 $RUN_UID:$RUN_GID"
elif chown -R "$RUN_UID:$RUN_GID" "$DATA_DIR" 2>/dev/null; then
  echo "    已把 $DATA_DIR 属主改为 $RUN_UID:$RUN_GID"
elif sudo -n chown -R "$RUN_UID:$RUN_GID" "$DATA_DIR" 2>/dev/null; then
  echo "    已用 sudo -n 把 $DATA_DIR 属主改为 $RUN_UID:$RUN_GID"
else
  warn "无法自动改属主，请手动执行：sudo chown -R $RUN_UID:$RUN_GID $DATA_DIR"
fi
chmod 700 "$DATA_DIR" 2>/dev/null || warn "chmod 700 $DATA_DIR 失败（不影响启动，但建议收紧权限）"

# ---------- 6) 启动容器 ----------
log "启动容器"
dc up -d

wait_health() {
  local i
  for i in $(seq 1 45); do
    if curl -fsS "http://127.0.0.1:$PORT/yanfield/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

log "等待健康检查（最多 90 秒）"
if ! wait_health; then
  warn "健康检查未通过，最近 60 行日志："
  dc logs --tail 60 yanfield || true
  die "容器未就绪。若日志出现 node:sqlite 报错，说明基础镜像 Node < 22.13，需把 Dockerfile 的 FROM 提到 node:22-bookworm-slim 或更新版本。"
fi
HEALTH="$(curl -fsS "http://127.0.0.1:$PORT/yanfield/api/health" || true)"
echo "    $HEALTH"
printf %s "$HEALTH" | grep -q '"schemaVersion":19' || die "health 未返回 schemaVersion 19：$HEALTH"

# ---------- 7) Tailscale HTTPS 反代 ----------
#
# 飞牛有两套 Tailscale：应用中心版（自管 socket，常见路径 /vol1/@appdata/tailscale/tailscaled.sock）
# 与原生包（默认 /var/run/tailscale/tailscaled.sock）。应用中心版会占住 tailscale0，原生服务起不来；
# 因此这里优先探测「真实在跑」的 daemon，并优先用它自带的 CLI（版本与 daemon 匹配）。
TS_DOMAIN=""
TS_PORT=443
TS_SOCK=""
TS_CLI="tailscale"
for cand in /var/run/tailscale/tailscaled.sock /run/tailscale/tailscaled.sock /vol1/@appdata/tailscale/tailscaled.sock; do
  if [[ -S "$cand" ]]; then TS_SOCK="$cand"; break; fi
done
if [[ -n "$TS_SOCK" && "$TS_SOCK" == /vol1/@appdata/* && -x /vol1/@appcenter/tailscale/bin/tailscale ]]; then
  TS_CLI=/vol1/@appcenter/tailscale/bin/tailscale
fi
# ts(): 统一带 --socket 调用，避免 CLU 打到不存在的默认 socket（会报 tailscaled.service not running）
ts() {
  if [[ -n "$TS_SOCK" ]]; then "$TS_CLI" --socket="$TS_SOCK" "$@"; else "$TS_CLI" "$@"; fi
}
if [[ $RUN_TS -eq 0 ]]; then
  warn "已指定 --no-ts，跳过 Tailscale。"
elif ! command -v tailscale >/dev/null 2>&1; then
  warn "未找到 tailscale 命令（未安装或不在 PATH）。装好后再执行本脚本即可补上反代。"
else
  log "检查 tailscale 状态"
  TS_STATUS="$(ts status 2>&1 | head -n 3 || true)"
  printf %s "$TS_STATUS" | sed 's/^/    /'
  if printf %s "$TS_STATUS" | grep -qi 'Logged out\|NeedsLogin\|stopped'; then
    warn "tailscale 未登录：请先执行 sudo tailscale up（浏览器完成授权）后重跑本脚本。"
  else
    # 优先从 serve status 取（它带真实端口）；再退回 status --json（注意 JSON 里冒号后有空格）
    TS_DOMAIN="$(ts serve status 2>/dev/null | grep -oE 'https://[^ /]+' | head -n1 | sed 's|https://||' | sed 's/\.$//')"
    if [[ -z "$TS_DOMAIN" ]]; then
      TS_DOMAIN="$(ts status --json 2>/dev/null | sed -n 's/.*"DNSName": *"\([^"]*\)".*/\1/p' | head -n1 | sed 's/\.$//')"
    fi
    # 访问源：非 443 时 URL 必须带端口，CORS 与验收都用它
    if [[ -n "$TS_DOMAIN" ]]; then
      if [[ $TS_PORT -eq 443 ]]; then TS_ORIGIN="https://$TS_DOMAIN"; else TS_ORIGIN="https://$TS_DOMAIN:$TS_PORT"; fi
    fi

    # 优先无 sudo（tailscale set --operator=<user> 后当前用户即可操作 serve）；
    # 只有确实没权限时才回退 sudo -n，避免被密码提示卡住。
    # 先试 443；飞牛的 Web 面板常占着 0.0.0.0:443，此时 serve 会拿不到 443（表现为返回 fnOS 自签证书），
    # 自动退到 8443（仍是 Let's Encrypt 正式证书，只是 URL 带端口）。
    SERVE_OK=0
    if ts serve --bg "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
      SERVE_OK=1; TS_PORT=443
    elif ts serve --bg --https=8443 "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
      SERVE_OK=1; TS_PORT=8443
    elif sudo -n tailscale serve --bg "http://127.0.0.1:$PORT" >/dev/null 2>&1; then
      SERVE_OK=1; TS_PORT=443
      echo "    tailscale serve 已启用（回退 sudo -n，443）"
    fi
    if [[ $SERVE_OK -eq 0 ]]; then
      warn "tailscale serve 未能启用。请手动运行：sudo tailscale serve --bg --https=8443 http://127.0.0.1:$PORT"
    elif [[ $TS_PORT -ne 443 ]]; then
      echo "    443 被飞牛 Web 面板占用，已改用 HTTPS 端口 $TS_PORT"
    fi
    ts serve status 2>/dev/null | sed 's/^/    /' || true
  fi
fi

# ---------- 8) 回填 CORS 并重载 ----------
if [[ -n "$TS_DOMAIN" ]]; then
  log "回填 YANFIELD_CORS_ORIGINS（保留原生壳来源）"
  NEW_ORIGINS="$NATIVE_ORIGINS,https://$TS_DOMAIN"
  if [[ $TS_PORT -ne 443 ]]; then NEW_ORIGINS="$NEW_ORIGINS,https://$TS_DOMAIN:$TS_PORT"; fi
  if grep -q "^YANFIELD_CORS_ORIGINS=" "$ENV_FILE"; then
    sed -i "s|^YANFIELD_CORS_ORIGINS=.*|YANFIELD_CORS_ORIGINS=$NEW_ORIGINS|" "$ENV_FILE"
  else
    echo "YANFIELD_CORS_ORIGINS=$NEW_ORIGINS" >> "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "    $NEW_ORIGINS"
  dc up -d >/dev/null
  wait_health || die "重载后健康检查未通过，请查看 docker 日志。"
  log "校验 CORS 是否生效"
  ACAO="$(curl -fsS -o /dev/null -D - -H "Origin: $TS_ORIGIN" "http://127.0.0.1:$PORT/yanfield/api/health" | tr -d '\r' | sed -n 's/^[Aa]ccess-[Cc]ontrol-[Aa]llow-[Oo]rigin: //p' | head -n1)"
  if [[ "$ACAO" == "$TS_ORIGIN" ]]; then
    echo "    ACAO=$ACAO"
  else
    warn "CORS 回显异常（期望 $TS_ORIGIN，实际 ${ACAO:-空}）"
  fi
else
  warn "未取得 Tailscale 域名，CORS 暂只保留原生壳来源；补好反代后重跑本脚本即可回填。"
fi

# ---------- 9) 每日 04:00 在线热备 ----------
log "配置每日 04:00 在线热备（VACUUM INTO，保留 14 份）"
CRON_CMD="cd $HERE && docker compose --env-file $ENV_FILE -f $COMPOSE_FILE exec -T yanfield node /app/scripts/backup-db.mjs --db /data/yanfield.db --dir /data/backups --keep 14 >> $DATA_DIR/backup.log 2>&1 $CRON_MARK"
CRON_LINE="0 4 * * * $CRON_CMD"
if [[ $DOCKER_IS_ROOT -eq 0 && $DOCKER == "docker" ]]; then
  CURRENT="$(crontab -l 2>/dev/null | grep -v "$CRON_MARK" || true)"
  { [[ -n "$CURRENT" ]] && printf %s\\n "$CURRENT"; printf %s\\n "$CRON_LINE"; } | crontab -
  echo "    已写入当前用户 crontab"
elif sudo -n crontab -l >/dev/null 2>&1 || sudo -n true 2>/dev/null; then
  CURRENT="$(sudo -n crontab -l 2>/dev/null | grep -v "$CRON_MARK" || true)"
  { [[ -n "$CURRENT" ]] && printf %s\\n "$CURRENT"; printf %s\\n "$CRON_LINE"; } | sudo -n crontab -
  echo "    已写入 root crontab"
else
  warn "无法自动写 crontab，请手动执行 crontab -e 添加下面这一行："
  echo "        $CRON_LINE"
fi
crontab -l 2>/dev/null | grep -F "$CRON_MARK" | sed 's/^/    /' || true

log "试跑一次热备"
if dc exec -T yanfield node /app/scripts/backup-db.mjs --db /data/yanfield.db --dir /data/backups --keep 14; then
  echo "    热备成功，快照目录：$BACKUP_DIR"
else
  die "热备试跑失败（见上方报错）。常见原因：scripts/ 与 src/ 未随源码上传到部署目录。"
fi
ls -1 "$BACKUP_DIR" 2>/dev/null | tail -n 3 | sed 's/^/    /' || true

# ---------- 10) 鉴权验收 ----------
log "鉴权验收（本机回环）"
STATUS_ANON="$(curl -fsS "http://127.0.0.1:$PORT/yanfield/api/auth/status")"
echo "    匿名：$STATUS_ANON"
printf %s "$STATUS_ANON" | grep -q '"authRequired":true' || warn "authRequired 不是 true"
printf %s "$STATUS_ANON" | grep -q '"authenticated":false' || warn "authenticated 不是 false"
STATUS_AUTH="$(curl -fsS -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/yanfield/api/auth/status")"
echo "    带令牌：$STATUS_AUTH"
printf %s "$STATUS_AUTH" | grep -q '"authenticated":true' || die "带 Bearer 访问未通过鉴权"

if [[ -n "$TS_DOMAIN" ]]; then
  log "通过 Tailscale HTTPS 验收"
  if curl -fsS --max-time 15 "$TS_ORIGIN/yanfield/api/health"; then
    echo
  else
    warn "$TS_ORIGIN 访问失败：确认 tailscale serve 已生效、HTTPS 证书已签发、且当前设备在同一 tailnet。"
  fi
fi

# ---------- 11) 汇总 ----------
printf '\n================ 部署完成 ================\n'
echo "容器：      $($DOCKER ps --filter name=yanfield-cloud-hub --format '{{.Status}}' 2>/dev/null || echo '未知')"
echo "本机地址：  http://127.0.0.1:$PORT/yanfield/api/health"
if [[ -n "${TS_ORIGIN:-}" ]]; then echo "HTTPS：     $TS_ORIGIN"; else echo "HTTPS：     未配置 tailscale serve"; fi
echo "数据目录：  $DATA_DIR（属主 $RUN_UID:$RUN_GID）"
echo "备份目录：  $BACKUP_DIR"
echo "CORS：      $(sed -n 's/^YANFIELD_CORS_ORIGINS=//p' "$ENV_FILE")"
echo
echo "查看访问令牌（配对电脑端与安卓 App 用）："
echo "    sed -n 's/^YANFIELD_ACCESS_TOKEN=//p' $ENV_FILE"
echo
echo "三条验收命令："
echo "    curl -s http://127.0.0.1:$PORT/yanfield/api/health"
echo "    curl -s http://127.0.0.1:$PORT/yanfield/api/auth/status"
echo "    curl -s -H \"Authorization: Bearer \$(sed -n 's/^YANFIELD_ACCESS_TOKEN=//p' $ENV_FILE)\" http://127.0.0.1:$PORT/yanfield/api/auth/status"
printf '==========================================\n'
