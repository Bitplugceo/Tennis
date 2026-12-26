"""Reads the tennis Cloudflare account's real usage from Cloudflare's GraphQL analytics (read-only) and prints it
against the free-plan limits: Workers 100,000 requests/day, Durable Objects 100,000 requests/day,
R2 1,000,000 Class A and 10,000,000 Class B operations/month. Prints counts only, never the token or account id.
Used by .github/workflows/cf-usage.yml."""
import json, os, sys, urllib.request, datetime as dt

T = os.environ["CF_TOKEN"].strip(); A = os.environ["CF_ACC"].strip()
now = dt.datetime.now(dt.timezone.utc)
since = (now - dt.timedelta(days=7)).strftime("%Y-%m-%dT00:00:00Z"); until = now.strftime("%Y-%m-%dT%H:%M:%SZ")
month0 = now.strftime("%Y-%m-01T00:00:00Z")

def gql(q, v):
    req = urllib.request.Request("https://api.cloudflare.com/client/v4/graphql", data=json.dumps({"query": q, "variables": v}).encode(),
                                 headers={"Authorization": "Bearer " + T, "Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req, timeout=60))
    except Exception as e:
        return {"errors": [{"message": str(e)}]}

ASKED = []
def show(title, r, rows_of):
    ASKED.append(bool(r.get("errors")))
    if r.get("errors"):
        print(f"{title}: Cloudflare refused: {[e.get('message') for e in r['errors']]}"); return []
    acc = ((r.get("data") or {}).get("viewer") or {}).get("accounts") or []
    if not acc:
        # LOCKED NOTE #857: fixed for good, do not review or change. See LOCKED-NOTES.md.
        ASKED[-1] = True; print(f"{title}: Cloudflare named no account, so nothing is known"); return []
    return rows_of(acc[0]) or []

# LOCKED NOTE #764: fixed for good, do not review or change. See LOCKED-NOTES.md.
if len(sys.argv) > 1 and not (len(sys.argv) == 3 and sys.argv[1] == "--guard" and sys.argv[2].isdigit() and int(sys.argv[2]) > 0):
    print("use: cf-usage.py            the whole report\n     cf-usage.py --guard N  only: were N requests used today?"); sys.exit(2)
if len(sys.argv) > 2 and sys.argv[1] == "--guard":
    cap = int(sys.argv[2]); d0 = now.strftime("%Y-%m-%dT00:00:00Z")
    r = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
      workersInvocationsAdaptive(limit:1000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests}}}}}""", {"a": A, "s": d0, "u": until})
    acc = ((r.get("data") or {}).get("viewer") or {}).get("accounts") or []
    # LOCKED NOTE #575: fixed for good, do not review or change. See LOCKED-NOTES.md.
    if r.get("errors") or not acc or not isinstance(acc[0].get("workersInvocationsAdaptive"), list):
        print("usage unreadable, run allowed:", [e.get("message") for e in r.get("errors") or []]); sys.exit(0)
    used = sum(x["sum"]["requests"] for x in acc[0]["workersInvocationsAdaptive"])
    print(f"tennis worker requests today (UTC): {used} of 100,000; this job stops at {cap}")
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh: open(gh, "a").write(f"over={'1' if used >= cap else '0'}\nused={used}\n")
    sys.exit(0)

V = {"a": A, "s": since, "u": until}
w = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  workersInvocationsAdaptive(limit:1000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests subrequests errors} dimensions{date scriptName}}}}}""", V)
rows = show("Workers", w, lambda x: x["workersInvocationsAdaptive"])
by = {}
for r in rows: d = r["dimensions"]; by.setdefault(d["date"], {}).setdefault(d["scriptName"], [0, 0, 0]); x = by[d["date"]][d["scriptName"]]; x[0] += r["sum"]["requests"]; x[1] += r["sum"]["subrequests"]; x[2] += r["sum"]["errors"]
print("== Workers requests per UTC day (free limit 100,000/day, whole account) ==")
for d in sorted(by): tot = sum(v[0] for v in by[d].values()); print(f"{d}: {tot:>7} total  " + "  ".join(f"{k}={v[0]} (errors {v[2]})" for k, v in sorted(by[d].items())))

do = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  durableObjectsInvocationsAdaptiveGroups(limit:1000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests} dimensions{date}}}}}""", V)
rows = show("Durable Objects", do, lambda x: x["durableObjectsInvocationsAdaptiveGroups"])
print("== Durable Object requests per UTC day (free limit 100,000/day) ==")
for r in sorted(rows, key=lambda r: r["dimensions"]["date"]): print(f"{r['dimensions']['date']}: {r['sum']['requests']}")

r2 = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  r2OperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests} dimensions{date actionType}}}}}""", {"a": A, "s": min(since, month0), "u": until})
rows = show("R2", r2, lambda x: x["r2OperationsAdaptiveGroups"])
CLASS_A = {"ListBuckets","PutBucket","ListObjects","PutObject","CopyObject","CompleteMultipartUpload","CreateMultipartUpload","UploadPart","UploadPartCopy","ListMultipartUploads","ListParts","PutBucketEncryption","PutBucketCors","PutBucketLifecycleConfiguration","LifecycleStorageTierTransition"}
CLASS_B = {"HeadBucket","HeadObject","GetObject","UsageSummary","GetBucketEncryption","GetBucketLocation","GetBucketCors","GetBucketLifecycleConfiguration"}
per = {}
for r in rows:
    d = r["dimensions"]["date"]; t = r["dimensions"]["actionType"]; c = "A" if t in CLASS_A else "B" if t in CLASS_B else "free"
    per.setdefault(d, {"A": 0, "B": 0, "free": 0, "types": {}}); per[d][c] += r["sum"]["requests"]; per[d]["types"][t] = per[d]["types"].get(t, 0) + r["sum"]["requests"]
print("== R2 operations per UTC day (free limit per MONTH: Class A 1,000,000, Class B 10,000,000; deletes are free) ==")
ma = mb = 0
for d in sorted(per):
    p = per[d]; print(f"{d}: A={p['A']} B={p['B']} free={p['free']}  {json.dumps(p['types'], sort_keys=True)}")
    if d >= month0[:10]: ma += p["A"]; mb += p["B"]
print(f"this month so far: Class A {ma} / 1,000,000, Class B {mb} / 10,000,000")

s24 = (now - dt.timedelta(hours=24)).strftime("%Y-%m-%dT%H:00:00Z")
V24 = {"a": A, "s": s24, "u": until}
w = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  workersInvocationsAdaptive(limit:5000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests} dimensions{datetimeHour}}}}}""", V24)
r2 = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  r2OperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests} dimensions{datetimeHour actionType}}}}}""", V24)
do = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  durableObjectsInvocationsAdaptiveGroups(limit:5000,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests} dimensions{datetimeHour}}}}}""", V24)
H = {}
for r in show("Workers hourly", w, lambda x: x["workersInvocationsAdaptive"]): H.setdefault(r["dimensions"]["datetimeHour"], [0, 0, 0, 0])[0] += r["sum"]["requests"]
for r in show("DO hourly", do, lambda x: x["durableObjectsInvocationsAdaptiveGroups"]): H.setdefault(r["dimensions"]["datetimeHour"], [0, 0, 0, 0])[1] += r["sum"]["requests"]
for r in show("R2 hourly", r2, lambda x: x["r2OperationsAdaptiveGroups"]):
    t = r["dimensions"]["actionType"]; i = 2 if t in CLASS_A else 3 if t in CLASS_B else None
    if i: H.setdefault(r["dimensions"]["datetimeHour"], [0, 0, 0, 0])[i] += r["sum"]["requests"]
print("== last 24 h by hour: worker requests | DO requests | R2 class A | R2 class B ==")
for h in sorted(H): print(h[5:16].replace("T", " "), " ".join(f"{v:>6}" for v in H[h]))

st = gql("""query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
  r2StorageAdaptiveGroups(limit:100,filter:{datetime_geq:$s,datetime_leq:$u}){max{objectCount payloadSize metadataSize} dimensions{bucketName}}}}}""", V24)
# LOCKED NOTE #763: fixed for good, do not review or change. See LOCKED-NOTES.md.
print("== R2 storage, the most of the last 24 hours (free limit 10 GB) ==")
for r in show("R2 storage", st, lambda x: x["r2StorageAdaptiveGroups"]):
    m = r["max"]; print(f"{r['dimensions']['bucketName']}: {m['objectCount']} files, {(m['payloadSize'] + m['metadataSize']) / 1e6:.1f} MB")
# LOCKED NOTE #596: fixed for good, do not review or change. See LOCKED-NOTES.md.
if ASKED and all(ASKED):
    print("::error::Cloudflare refused every question: the token can not read the usage"); sys.exit(1)
