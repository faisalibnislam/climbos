import json, glob, sys, os
root = sys.argv[1]; out = sys.argv[2]
GROUPS = {"crm":[53],"ecommerce":[6],"booking":[72,93,104],"analytics":[10],"ads":[36,77],"email":[32,75],"chat":[52],"hosting":[62,63,88]}
cat2group = {c:g for g,cs in GROUPS.items() for c in cs}
cats = json.load(open(os.path.join(root,'src/categories.json')))
keep = {}
FIELDS = ["html","scriptSrc","scripts","meta","headers","cookies"]
for f in sorted(glob.glob(os.path.join(root,'src/technologies/*.json'))):
    for name, t in json.load(open(f)).items():
        groups = sorted({cat2group[c] for c in t.get("cats",[]) if c in cat2group})
        if not groups: continue
        rule = {}
        for k in FIELDS:
            v = t.get(k)
            if not v: continue
            if isinstance(v,str): v=[v]
            if isinstance(v,list):
                v=[x for x in v if isinstance(x,str) and len(x)<=400]
                if v: rule[k]=v
            elif isinstance(v,dict):
                v={kk.lower():vv for kk,vv in v.items() if isinstance(vv,str) and len(vv)<=400}
                if v: rule[k]=v
        if not rule: continue
        rule["groups"]=groups
        rule["cats"]=[cats[str(c)]["name"] for c in t.get("cats",[]) if str(c) in cats]
        if t.get("website"): rule["website"]=t["website"]
        keep[name]=rule
json.dump({"source":"https://github.com/enthec/webappanalyzer","commit":sys.argv[3] if len(sys.argv)>3 else None,"licence":"GPL-3.0-only","groups":GROUPS,"technologies":keep}, open(out,"w"), separators=(",",":"), sort_keys=True)
print(len(keep), os.path.getsize(out))
