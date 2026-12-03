#!/usr/bin/env bash
set -Eeuo pipefail

release_dir="${1:?Usage: promote-release.sh <release-dir> [site-dir]}"
site_dir="${2:-/var/www/image2pindou}"

if [[ ! -d "$release_dir" || ! -f "$release_dir/index.html" ]]; then
  echo "Release directory must contain index.html: $release_dir" >&2
  exit 1
fi

site_parent="$(dirname "$site_dir")"
backup_dir="${site_dir}.backup-$(date +%Y%m%d-%H%M%S)"
old_site_moved=0

# Immutable asset URLs can remain in already-open tabs and older service workers.
# Keep one previous asset generation alongside the new build to prevent chunk 404s.
if [[ -d "$site_dir/assets" ]]; then
  mkdir -p "$release_dir/assets"
  cp -a --update=none "$site_dir/assets/." "$release_dir/assets/"
fi

rollback() {
  if [[ "$old_site_moved" -eq 1 && -d "$backup_dir" ]]; then
    rm -rf "${site_dir}.failed"
    [[ -d "$site_dir" ]] && mv "$site_dir" "${site_dir}.failed"
    mv "$backup_dir" "$site_dir"
  fi
}
trap rollback ERR

mkdir -p "$site_parent"
if [[ -d "$site_dir" ]]; then
  mv "$site_dir" "$backup_dir"
  old_site_moved=1
fi
mv "$release_dir" "$site_dir"
chown -R root:root "$site_dir"
# scp/临时目录可能把发布目录带成 0700；统一静态站点权限，确保 nginx worker 可遍历读取。
find "$site_dir" -type d -exec chmod 755 {} +
find "$site_dir" -type f -exec chmod 644 {} +
nginx -t
systemctl reload nginx

trap - ERR
echo "Promoted $site_dir (rollback: $backup_dir)"

# 每次发布都会留下一份完整站点副本（含 bg-model 时约 130M）。只保留最近几份，
# 避免 10G 小盘被历史备份慢慢吃满；备份目录名带 yyyymmdd-HHMMSS，按名称排序即时间顺序。
keep_backups="${KEEP_BACKUPS:-3}"
[[ "$keep_backups" =~ ^[0-9]+$ ]] || keep_backups=3
if (( keep_backups < 1 )); then
  keep_backups=1
fi
shopt -s nullglob
backups=( "$site_parent/$(basename "$site_dir").backup-"* )
prune_count=$(( ${#backups[@]} - keep_backups ))
for ((i = 0; i < prune_count; i++)); do
  echo "Pruning old backup: ${backups[$i]}"
  rm -rf -- "${backups[$i]}" || echo "Warning: could not remove ${backups[$i]}" >&2
done
