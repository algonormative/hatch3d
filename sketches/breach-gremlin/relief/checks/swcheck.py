"""swcheck.py <swatch dir>: each swatch drawn as it will plot (a PNG beside it), its ink bounds, length, and worst 10 mm window at a slightly wide pen."""
import re,sys
import numpy as np
from PIL import Image,ImageDraw
PX=20;W={'black':(.55,(28,28,30)),'silver':(.42,(196,200,204)),'gold':(.39,(201,165,74))}
for f,paper in ((sys.argv[1]+'/swatch-gold.svg',(224,177,58)),(sys.argv[1]+'/swatch-black.svg',(20,20,22))):
    s=open(f).read(); w,h=map(float,re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"',s).groups())
    im=Image.new('RGB',(int(w*PX),int(h*PX)),paper); ink=Image.new('1',im.size,0); d=ImageDraw.Draw(im); di=ImageDraw.Draw(ink); L=0; pts=[]
    parts=re.split(r'(<g inkscape[^>]*>)',s)
    for i in range(1,len(parts),2):
        pen=re.search(r'data-pen-id="([^"]+)"',parts[i]).group(1)
        for dd in re.findall(r'd="M([^"]+)"',parts[i+1]):
            q=[tuple(map(float,p.split(','))) for p in dd.split('L')]; pts+=q
            L+=sum(((a[0]-b[0])**2+(a[1]-b[1])**2)**.5 for a,b in zip(q,q[1:]))
            z=[(x*PX,y*PX) for x,y in q]; d.line(z,fill=W[pen][1],width=round(W[pen][0]*PX),joint='curve'); di.line(z,fill=1,width=round(W[pen][0]*PX*1.15),joint='curve')
    a=np.asarray(ink).astype(float); k=200; c=np.pad(a.cumsum(0).cumsum(1),((1,0),(1,0))); m=(c[k:,k:]-c[:-k,k:]-c[k:,:-k]+c[:-k,:-k])/k/k
    x=np.array(pts); print(f.split('/')[-1],'ink bounds',x.min(0).round(1),x.max(0).round(1),'length m',round(L/1000,2),'worst 10mm (wide pen)',round(m.max(),3))
    im.resize((im.width//2,im.height//2),Image.LANCZOS).save(f.replace('.svg','.png'))
