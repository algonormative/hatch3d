"""crop.py <png> <out> x0 y0 x1 y1: a region of an assembled PNG, in page mm."""
import sys
from PIL import Image
src,dst,x0,y0,x1,y1=sys.argv[1],sys.argv[2],*map(float,sys.argv[3:7])
im=Image.open(src).convert('RGB');s=im.size[0]/279.4  # px per mm: every sheet is 279.4 mm wide
im.crop([int(v*s) for v in (x0,y0,x1,y1)]).save(dst);print(im.size)
