#!/usr/bin/env bash
# Deploys the orders agent on a running development cluster, with a shop and three customers.
#
#   merod local --nodes 1 --base-port 2600 --dir "$DEMO/merod" --fresh &   # node 1 on :2601
#   MPK=<dir with inference.mpk sql.mpk kv.mpk agent.mpk> DEMO=<state dir> ./setup.sh
#
# The shop: a Confidential SQL dataset (orders, payments, returns) with a policy per customer
# that shows them only their own rows, through the agent (`via`). The agent: created with its
# own inference and its own memory (KV), linked to the shop's SQL. Ann and Bob let the agent
# act as them; Carol does not. Writes the ids to $DEMO/demo.env.
set -euo pipefail

: "${MPK:?MPK: the directory with the packed releases}"
: "${DEMO:?DEMO: a state directory}"
N=${N:-http://127.0.0.1:2601}
mkdir -p "$DEMO"
export CALIMERO_HOME=$DEMO/owner
PK=$DEMO/owner.passkey.json
as() { local who=$1; shift; CALIMERO_HOME=$DEMO/$who meroctl "$@"; }
owner_call() { meroctl call -i "$1" "$2" --args "$3" --dev-passkey "$PK" >/dev/null; }
retry() { for _ in $(seq 60); do "$@" >/dev/null 2>&1 && return; sleep 1; done; "$@"; }

retry meroctl node add local "$N" --allow-mock
retry meroctl login --dev-passkey "$PK" --name shop-owner
org=$(meroctl org create shop | jq -er .orgId)

declare -A ID
for who in ann bob carol; do
  as "$who" node add local "$N" --allow-mock >/dev/null
  ID[$who]=$(as "$who" login --dev-passkey "$DEMO/$who.passkey.json" --name "$who" | jq -er .accountId)
  token=$(meroctl org invite "$org" --dev-passkey "$PK" | jq -er .token)
  as "$who" org join "$token" >/dev/null
done

# The packages the agent creates with each instance.
meroctl package install --path "$MPK/inference.mpk" --org "$org" >/dev/null
meroctl package install --path "$MPK/kv.mpk" --org "$org" >/dev/null

S=$(meroctl instance create --name shop-sql --path "$MPK/sql.mpk" --org "$org" | jq -er .appId)
created=$(meroctl instance create --name support-agent --path "$MPK/agent.mpk" --org "$org")
A=$(jq -er .appId <<<"$created")
I=$(jq -er .links.inference <<<"$created")
M=$(jq -er .links.memory <<<"$created")
meroctl raw put "/apps/$A/links/sql" "{\"app\":\"$S\"}" --dev-passkey "$PK" >/dev/null
for app in "$A" "$S" "$I" "$M"; do meroctl instance access "$app" --grant org >/dev/null; done

# The shop's data.
owner_call "$S" ddl '{"sql":"CREATE TABLE orders (id TEXT PRIMARY KEY, customer TEXT, item TEXT, status TEXT, promised_day INT, shipped_day INT)"}'
owner_call "$S" ddl '{"sql":"CREATE TABLE payments (id TEXT PRIMARY KEY, customer TEXT, card_number TEXT, amount INT)"}'
owner_call "$S" ddl '{"sql":"CREATE TABLE returns (id TEXT PRIMARY KEY, customer TEXT, order_id TEXT, reason TEXT, status TEXT)"}'
a=${ID[ann]} b=${ID[bob]} c=${ID[carol]}
owner_call "$S" execute "{\"sql\":\"INSERT INTO orders VALUES ('o1','$a','kettle','shipped',10,14), ('o2','$a','teapot','shipped',12,12), ('o3','$a','mug','open',20,NULL), ('o4','$b','bicycle','shipped',5,30), ('o5','$c','lamp','shipped',8,9)\"}"
owner_call "$S" execute "{\"sql\":\"INSERT INTO payments VALUES ('p1','$a','4111-ANN-CARD',30), ('p2','$b','5500-BOB-CARD',900), ('p3','$c','3700-CAROL-CARD',45)\"}"
for who in ann bob carol; do
  id=${ID[$who]}
  cols_orders='{"id":"allow","customer":"allow","item":"allow","status":"allow","promised_day":"allow","shipped_day":"allow"}'
  cols_pay='{"id":"allow","customer":"allow","amount":"allow"}'
  cols_ret='{"id":"allow","customer":"allow","order_id":"allow","reason":"allow","status":"allow"}'
  for spec in "orders:$cols_orders:false" "payments:$cols_pay:false" "returns:$cols_ret:true"; do
    table=${spec%%:*}; rest=${spec#*:}; cols=${rest%:*}; write=${rest##*:}
    owner_call "$S" setPolicy "{\"table\":\"$table\",\"principal\":\"account:$id\",\"policy\":{\"level\":\"rows\",\"columns\":$cols,\"rowFilter\":\"customer = '$id'\",\"write\":$write,\"via\":[\"app:$A\"]}}"
  done
done

# The agent's memory: a store it created. On rc.40 KV's init saw no unit (`env::unit_of()`
# was None), so it granted the owner instead of the agent; the owner grants the agent its
# store's `default` bucket, as ordinary grants (passkey), in the open.
for right in read write; do
  owner_call "$M" grant "{\"bucket\":\"default\",\"principal\":\"app:$A\",\"right\":\"$right\"}"
done

# Inference: the model the agent asks for, and a monthly cap per member.
owner_call "$I" setModels '{"models":["deepseek-ai/DeepSeek-V3.1"]}'
owner_call "$I" setAccess '{"principal":"role:member","allowed":true,"monthlyTokens":"200000"}'

# Ann and Bob let the agent act as them on the shop's SQL and its inference. Carol does not.
for who in ann bob; do
  for target in "$S" "$I"; do
    as "$who" raw put "/apps/$A/delegations/$target" '{}' --dev-passkey "$DEMO/$who.passkey.json" >/dev/null
  done
done

cat >"$DEMO/demo.env" <<EOF
N=$N
DEMO=$DEMO
ORG=$org
A=$A
S=$S
I=$I
M=$M
ANN=${ID[ann]}
BOB=${ID[bob]}
CAROL=${ID[carol]}
EOF
echo "demo ready: $DEMO/demo.env"
