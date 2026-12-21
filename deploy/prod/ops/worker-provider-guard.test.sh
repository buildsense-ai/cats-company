#!/usr/bin/env bash
set -euo pipefail
ops="$(cd "$(dirname "$0")" && pwd)"
grep -Fq 'COPY deploy/prod/ops /opt/catsco/ops' "$ops/../../Dockerfile.server"
grep -Fq 'chmod 0755 /opt/catsco/ops/*.sh' "$ops/../../Dockerfile.server"
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
mkdir -p opt/catsco/ops
cp "$ops"/{worker-provider-guard,worker-deployment-profile,renew-worker,destroy-worker}.sh opt/catsco/ops/
chmod 0755 opt/catsco/ops/*.sh
export PATH="$PWD:$PATH" CTYUN_WORKER_REGION_ID=test CTYUN_WORKER_STATE_ROOT="$PWD/state" CATSCO_WORKER_DEPLOYMENT_JSON=''
cat >ctyun-cli <<'EOF'
#!/usr/bin/env bash
set -eu
echo "$*" >>calls
result='{}'
case "$2" in
  ListEcsInstances)
    id=i-test; expiry=2020-01-01T00:00:00Z; status=expired
    if [[ $(grep -c ListEcsInstances calls) -gt 1 ]]; then
      [[ $scenario != swapped ]] || id=i-other
      [[ $scenario != extended ]] || expiry=2020-01-01T00:00:00.001Z
    fi
    if grep -q ResubscribeEcsInstance calls; then expiry=2030-01-01T00:00:00Z; status=running; fi
    if grep -q UnsubscribeEcsInstance calls; then status=unsubscribed; fi
    row=$(printf '{"instanceName":"worker-demo","instanceID":"%s","instanceStatus":"%s","expiredTime":"%s"}' "$id" "$status" "$expiry")
    [[ $scenario != duplicate ]] || row="$row,$row"
    if [[ $scenario == missing ]] || grep -q DestroyEcsInstance calls; then row=''; fi
    result="{\"results\":[$row]}" ;;
  GetEcsAutoRenewConfig)
    [[ $* == *'--instanceID i-test '* ]] || exit 1
    value=0
    [[ $scenario != unknown ]] || value=null
    [[ $scenario != enabled ]] || value=1
    if [[ $scenario == late ]] && grep -q UnsubscribeEcsInstance calls; then value=1; fi
    result="{\"autoRenewStatus\":$value}" ;;
  ResubscribeEcsInstance) [[ $scenario != lost-receipt ]] || exit 1 ;;
  UnsubscribeEcsInstance|DestroyEcsInstance|GetEcsKeypairDetails|UpdateEcsAutoRenewConfig) ;;
  *) exit 1 ;;
esac
printf '{"statusCode":800,"returnObj":%s}\n' "$result"
EOF
chmod +x ctyun-cli
[[ $(command -v ctyun-cli) == "$PWD/ctyun-cli" ]]
run() {
  : >calls
  export scenario="$1"
  local script="opt/catsco/ops/$2-worker.sh"
  shift 2
  "$script" --name demo "$@" >out
}
reject() {
  if run "$@"; then echo "unexpected success: $*" >&2; exit 1; fi
  if grep -Ev 'ecs (ListEcsInstances|GetEcsAutoRenewConfig) ' calls; then exit 1; fi
}
renew=(renew --expected-provider-expiry 2020-01-01T08:00:00+08:00 --expected-instance-id i-test)
destroy=(destroy --guard-paid-through --expected-expires-at 2020-01-01T00:00:00Z --expected-delete-after 2020-01-02T00:00:00Z)
run ok renew --probe-only
[[ $(wc -l <out) == 1 && $(wc -l <calls) == 2 ]]
jq -e '. == {expires_at:"2020-01-01T00:00:00Z",auto_renew:false,instance_id:"i-test"}' out
run enabled renew --probe-only
jq -e '.auto_renew == true' out
for mode in missing duplicate unknown; do reject "$mode" renew --probe-only; done
for mode in missing duplicate unknown swapped extended enabled; do
  reject "$mode" "${renew[@]}"
  reject "$mode" "${destroy[@]}"
done
reject ok renew --expected-instance-id i-test
reject ok destroy --guard-paid-through
reject ok "${destroy[@]:0:5}" 2099-01-01T00:00:00Z
run ok "${renew[@]}"
order=$(grep ResubscribeEcsInstance calls)
run ok "${renew[@]}"
[[ $(grep ResubscribeEcsInstance calls) == "$order" ]]
if run lost-receipt "${renew[@]}"; then exit 1; fi
[[ $(grep -c ResubscribeEcsInstance calls) == 1 ]]
if run late "${destroy[@]}"; then exit 1; fi
grep -q UnsubscribeEcsInstance calls
if grep -q DestroyEcsInstance calls; then exit 1; fi
run ok "${destroy[@]}"
jq -e '.status == "destroyed"' out
echo 'worker provider guard tests passed'
