"""hidden.py <build dir> <sketch dir>: the hidden fists' distance to every window, ink in the small windows, and each sheet's ink bounds (SHEET=11x14 for that sheet)."""
import json,re,sys,os
K=355.6/431.8 if os.environ.get('SHEET')=='11x14' else 1  # the full-frame figure keeps its x on 11x14 and shrinks by K in y
from shapely.geometry import LineString,Polygon
from shapely.strtree import STRtree
from shapely.ops import unary_union
O,R=sys.argv[1:3]
def lines(p):
    s=open(p).read(); out=[]
    for d in re.findall(r'\sd="([^"]+)"',s):
        for sub in re.split(r'(?=M)',d):
            q=[(float(x),float(y)) for x,y in re.findall(r'(-?[\d.]+),(-?[\d.]+)',sub)]
            if len(q)>1: out.append(LineString(q))
    return out
wins=[Polygon(w).buffer(0) for w in json.load(open(O+'/assembled.json'))['windows']]
L=lines(O+'/ply-gold/plot.svg'); print('gold lines',len(L),'total m',round(sum(l.length for l in L)/1000,1))
F=json.load(open(R+'/traces/portal-full-lines.json'))
for k,f in enumerate(F['fists']):
    hand=max((Polygon([(x,y*K) for x,y in r]).buffer(0) for r in f),key=lambda p:p.area)
    mine=[l.intersection(hand.buffer(1.2)) for l in L if l.intersects(hand)]
    print('fist',k,'bounds',[round(x) for x in hand.bounds],'clay to nearest window mm',round(min(hand.distance(w) for w in wins),2),'| nearest drawn hand line mm',round(min(m.distance(w) for m in mine for w in wins),2),'| lines',len(mine))
small=unary_union(wins[1:])
print('ink mm inside eyes/crown/pixels',round(sum(l.intersection(small).length for l in L),2),'within 1.9 of them',round(sum(l.intersection(small.buffer(1.9)).length for l in L),2))
for n in ('black','gold'):
    X=lines(O+f'/ply-{n}/plot.svg'); b=[l.bounds for l in X]; print(n,'ink bounds',[round(f(x[i] for x in b),1) for i,f in ((0,min),(1,min),(2,max),(3,max))])
