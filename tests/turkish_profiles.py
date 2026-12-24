"""QA comparison of the installed narrators on the same short script."""
import json
import os
from pathlib import Path
import subprocess
import sys

out = Path(sys.argv[1]).resolve()
env = {**os.environ, "VM_DATA":str(out / "vm-profile-data")}
phrase = "Ege, ışığı açar mısın? Bugün İzmir'de hava çok güzel. Ege'nin arkadaşı Çağıl, Iğdır'dan İstanbul'a geldi. Ayşe, saat 15:30'da burada ol."
for rep in range(1,4):
    for variant, speed, timbre, rhythm in [("default",1,0.667,0.8),("steady",0.95,0.5,0.25)]:
        lang = "tr-cem"
        args = dict(goal="narrate",project=str(out/("readings"+str(rep))),text=phrase,language=lang,
                    speed=speed,timbreVariation=timbre,rhythmVariation=rhythm)
        data = subprocess.check_output(["bash","engine/runtime.sh","recipe"], env=env, input=json.dumps(args),text=True)
        path=next(json.loads(l[10:])["files"][0] for l in data.splitlines() if l.startswith("VM_RESULT "))
        (out/(lang+"-"+variant+str(rep)+".wav")).write_bytes(Path(path).read_bytes())
        print("Read",lang,variant,flush=True)
