"""Independent of optimize.py: draw both files at real pen widths, compare pixels per pen."""
import sys
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image,ImageDraw
from scipy import ndimage as ndi
PX=20; W={'black':.55,'silver':.42,'gold':.39,'cut':.35}
def ras(p):
    r=ET.parse(p).getroot(); w,h=map(float,r.get('viewBox').split()[2:]); out={}; n={}
    for g in r:
        pen=g.get('data-pen-id'); im=Image.new('1',(int(w*PX),int(h*PX)),0); d=ImageDraw.Draw(im); k=round(W[pen]*PX); c=0
        for e in g.iter():
            if not e.tag.endswith('path'): continue
            for sub in e.get('d').split('M')[1:]:
                q=[tuple(float(v)*PX for v in t.split(',')) for t in sub.replace('Z','').split('L')]
                d.line(q,fill=1,width=k,joint='curve'); c+=1
                for x,y in (q[0],q[-1]): d.ellipse([x-k/2,y-k/2,x+k/2,y+k/2],fill=1)
        key=g.get('{http://www.inkscape.org/namespaces/inkscape}label'); out[key]=np.asarray(im); n[key]=c
    return out,n
for a,b in zip(sys.argv[1::2],sys.argv[2::2]):
    A,na=ras(a);B,nb=ras(b); print(a.split('relief/')[-1],'layers same:',list(A)==list(B))
    for k in A:
        lost=A[k]&~B[k]; new=B[k]&~A[k]
        dl=ndi.distance_transform_edt(~B[k])[lost].max()/PX if lost.any() else 0
        dn=ndi.distance_transform_edt(~A[k])[new].max()/PX if new.any() else 0
        # biggest solid spot lost/gained: how wide a hole
        wl=ndi.distance_transform_edt(lost).max()*2/PX; wn=ndi.distance_transform_edt(new).max()*2/PX
        print('  ',k,f'strokes {na[k]}->{nb[k]} ink lost {lost.sum()/A[k].sum()*100:.2f}% gained {new.sum()/A[k].sum()*100:.2f}% | deepest lost {dl:.2f} mm gained {dn:.2f} mm | widest lost spot {wl:.2f} mm gained {wn:.2f} mm')
