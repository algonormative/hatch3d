"""Swatches: real patches of the approved plot files, moved onto small pages, strokes in plotting order."""
import re,sys
from shapely.geometry import LineString,box
SRC,OUT=sys.argv[1:3]
import os
K=355.6/431.8 if os.environ.get('SHEET')=='11x14' else 1; DX=(279.4/K-279.4)/2 if K!=1 else 0
at=lambda p:(p if K==1 else ((p[0]+DX)*K,p[1]*K,(p[2]+DX)*K,p[3]*K,p[4],p[5]))  # the same places, on the smaller sheet
def layers(p):
    s=open(p).read(); heads=list(re.finditer(r'<g inkscape:groupmode="layer"[^>]*>',s)); out=[]
    for i,h in enumerate(heads):
        body=s[h.end():heads[i+1].start() if i+1<len(heads) else len(s)]
        ls=[]
        for d in re.findall(r'<path d="([^"]+)"',body):
            for sub in re.split(r'(?=M)',d):
                q=[(float(x),float(y)) for x,y in re.findall(r'(-?[\d.]+),(-?[\d.]+)',sub)]
                if len(q)>1: ls.append(q)
        out.append((h.group(0),ls))
    return out
def make(src,name,w,h,patches):
    body=[]; n={}
    for head,ls in layers(src):
        if 'label="3-cut"' in head: continue
        lab=re.search(r'label="([^"]+)"',head).group(1); paths=[]
        for x0,y0,x1,y1,tx,ty in map(at,patches):
            b=box(x0,y0,x1,y1)
            for q in ls:
                g=LineString(q).intersection(b)
                for part in (g.geoms if hasattr(g,'geoms') else [g]):
                    if part.geom_type=='LineString' and part.length>=0.6:
                        paths.append('<path d="M'+'L'.join(f'{x-x0+tx:.3f},{y-y0+ty:.3f}' for x,y in part.coords)+'"/>')
        n[lab]=len(paths)
        if paths: body.append(head+'\n'+'\n'.join(paths)+'\n</g>')
    open(f'{OUT}/{name}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="{w}mm" height="{h}mm" viewBox="0 0 {w} {h}">\n'+'\n'.join(body)+'\n</svg>\n')
    print(name,f'{w}x{h} mm',n)
make(SRC+'/ply-gold/plot.svg','swatch-gold',90,90,[(100,238,170,308,10,10)])
make(SRC+'/ply-black/plot.svg','swatch-black',140,80,[(38,106,93,166,10,10),(105,112,160,172,75,10)])
