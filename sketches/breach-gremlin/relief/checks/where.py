"""where.py checks/over.py <build>...: where the gold sheet goes over 45 % at a stricter, report-like Micron width (0.63 mm), as regions. Run from the repository root."""
import sys,numpy as np
sys.argv=sys.argv[:1]+sys.argv[1:]
src=open(sys.argv[1]).read().split('for b in sys.argv')[0]; exec(src)
# windows over 45% on a stricter, report-like width (0.63 mm ≈ report.py's reading)
for b in sys.argv[2:]:
    a=ras(f'sketch-output/breach-gremlin/relief/{b}/ply-gold/plot.svg',{'black':.63}).astype(np.float32); k=10*PX
    c=np.pad(a.cumsum(0,dtype=np.float64).cumsum(1),((1,0),(1,0))); m=((c[k:,k:]-c[:-k,k:]-c[k:,:-k]+c[:-k,:-k])/k/k)[::10,::10]
    o=m>.45; lab,n=ndi.label(o); print(b,'worst',round(m.max(),3),'regions',n)
    for i,sl in enumerate(ndi.find_objects(lab)): print('  centres x',[sl[1].start*.5+5,sl[1].stop*.5+5],'y',[sl[0].start*.5+5,sl[0].stop*.5+5],'max',round(m[sl].max(),3))
