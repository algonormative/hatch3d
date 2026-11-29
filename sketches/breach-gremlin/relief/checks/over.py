"""over.py <build>...: each build's worst 10 mm windows on both sheets at the pens' real widths, and how much of each sheet is over 45/50/55 %. Run from the repository root."""
import re,sys
import numpy as np
from PIL import Image,ImageDraw
from scipy import ndimage as ndi
PX=20
def ras(p,w):
    s=open(p).read(); im=Image.new('1',(int(279.4*PX),int(431.8*PX)),0); d=ImageDraw.Draw(im)
    parts=re.split(r'(<g[^>]*inkscape:label="[^"]+"[^>]*>)',s)
    for i in range(1,len(parts),2):
        n=re.search(r'label="([^"]+)"',parts[i]).group(1)
        for k,v in w.items():
            if n.endswith(k):
                for dd in re.findall(r'\sd="([^"]+)"',parts[i+1]):
                    for sub in re.split(r'(?=M)',dd):
                        q=[(float(x)*PX,float(y)*PX) for x,y in re.findall(r'(-?[\d.]+),(-?[\d.]+)',sub)]
                        if len(q)>1: d.line(q,fill=1,width=round(v*PX),joint='curve')
    return np.asarray(im)
def rep(name,p,w):
    a=ras(p,w).astype(np.float32); k=10*PX
    c=np.pad(a.cumsum(0,dtype=np.float64).cumsum(1),((1,0),(1,0))); m=((c[k:,k:]-c[:-k,k:]-c[k:,:-k]+c[:-k,:-k])/k/k)[::10,::10]
    print(name,'worst',round(m.max()*100,1),'at',[float(v)*.5+5 for v in np.unravel_index(m.argmax(),m.shape)][::-1],'share of 10mm windows >45%:',round((m>.45).mean()*100,1),'% >50%:',round((m>.5).mean()*100,1),'% >55%',round((m>.55).mean()*100,2))
for b in sys.argv[1:]:
    rep(b+' gold',f'sketch-output/breach-gremlin/relief/{b}/ply-gold/plot.svg',{'black':.55}); rep(b+' black',f'sketch-output/breach-gremlin/relief/{b}/ply-black/plot.svg',{'silver':.42,'gold':.39})
