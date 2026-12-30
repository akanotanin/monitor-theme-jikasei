#!/bin/bash
# 最终护栏复跑：一个个跑（每个都要起 headless Chrome，连着跑会抢端口），结果汇总到一个文件。
# （与其余同族主题的 sweep_final.sh 同构；jikasei 侧 2026-10-14 才补上这份清单。）
cd "$(dirname "$0")/.." || exit 1
OUT="shots/sweep-final.txt"
: > "$OUT"
# verify_icons / verify_farm_entry 默认都要 5199：本机只要别的会话留着一个 serve 占着它，
# 这两支就 EADDRINUSE 直接退出、连摘要行都不打 —— sweep 里只显示「没抓到结果行」这种静默假红。
# 统一给它们错开端口（两支各自认 FARM_PORT / ICON_PORT）。
# ★2026-10-14 又踩一次：残留的 serve 占着 5199 时 verify_farm_entry 静默假红；
#   先 `netstat -ano | grep 5199` 找到 PID 杀掉（或改用 FARM_PORT）再判真红假红。
export FARM_PORT=5899 ICON_PORT=5898
# 需要活站 / 隧道参数的两支不进裸跑清单（单独跑，用法见各自文件头）；其余每一支都要退出码 0
# 且打出摘要才算——只收尾行会吞掉「摘要前的 FAIL 行」和崩溃（EADDRINUSE 之类），看着全绿其实没跑。
SKIP_LIVE=" verify_latency_range verify_detail_preload "
bad=0
for t in verify_globe_colors verify_globe_coverage verify_globe_land verify_globe_spin \
         verify_appearance verify_icons verify_touch_targets verify_footer_credit \
         verify_search verify_detail_charts verify_chart_palette verify_title verify_farm_entry \
         verify_latency_range verify_detail_preload \
         verify_public_remark verify_card_style_menu verify_card_styles verify_card_form \
         verify_card_expiry_fit verify_offline_last \
         verify_globe_layout verify_summary verify_globe \
         verify_globe_scale verify_offline_time verify_visibility \
         verify_region_names verify_hub141 verify_many_nodes; do
  if [[ "$SKIP_LIVE" == *" $t "* ]]; then
    printf "%-26s %s\n" "$t" "（需活站参数，单独跑）" | tee -a "$OUT"
    continue
  fi
  out=$(node "tools/$t.mjs" 2>&1); rc=$?
  summary=$(printf '%s\n' "$out" | grep -E "[0-9]+ PASS / [0-9]+ FAIL|ALL PASS|[0-9]+ 条通过|[0-9]+ 个视角通过|PASS [0-9]+ / FAIL [0-9]+|全部通过|FAIL [0-9]+ 条" | tail -1)
  line="$summary"
  if [ -z "$line" ]; then line=$(printf '%s\n' "$out" | tail -1 | cut -c1-140); fi
  # ★ 退出码 0 也不算完：摘要里 FAIL 计数非 0、或根本没抓到摘要行，都判失败（防脚本自己吞错）。
  summary_failed=0
  if printf '%s\n' "$summary" | grep -qE 'FAIL [1-9][0-9]*|[1-9][0-9]* FAIL|[1-9][0-9]* 条失败|[1-9][0-9]* 处不符'; then summary_failed=1; fi
  if [ $rc -ne 0 ] || [ -z "$summary" ] || [ $summary_failed -ne 0 ]; then
    bad=1
    printf "%-26s %s [rc=%s]\n" "$t" "${line:-（无输出）}" "$rc" | tee -a "$OUT"
  else
    printf "%-26s %s\n" "$t" "$summary" | tee -a "$OUT"
  fi
  sleep 2
done
# 注：① verify_latency_range / verify_detail_preload 需活站参数（用法见各文件头）；
#     ② verify_settings_dialog 用法 `<theme.json> <截图前缀> [baseUrl=http://127.0.0.1:28081]`，
#        verify_live_globe_toggle 要对活站点跑 —— 都不在这份裸跑清单里。
if [ $bad -ne 0 ]; then
  echo "===== 有护栏失败（看上面 [rc=非0] 的行）=====" | tee -a "$OUT"
  exit 1
fi
echo "===== 跑完：全部通过 =====" | tee -a "$OUT"
