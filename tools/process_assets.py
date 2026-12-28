from PIL import Image, ImageFilter
import os, glob
root=os.path.expanduser('~/workspace/clay-lofi-aurora-relay')
raw=os.path.join(root,'assets/raw'); out=os.path.join(root,'assets')
def find(pat):
    return sorted(glob.glob(os.path.join(raw,pat)))[0]
bg=Image.open(find('*premium-painterly*.webp')).convert('RGB')
bg.resize((1600,900),Image.LANCZOS).save(os.path.join(out,'bg.jpg'),quality=88,optimize=True)

def chroma(path):
    im=Image.open(path).convert('RGBA'); px=im.load(); w,h=im.size
    for y in range(h):
        for x in range(w):
            r,g,b,a=px[x,y]
            # green dominance
            dom=g-max(r,b)
            if g>90 and dom>35:
                alpha=max(0,min(255,int(255*(1-(dom-35)/90))))
                # despill
                g=min(g,max(r,b)+18)
                px[x,y]=(r,g,b,alpha)
    return im

def trim(im,pad=18):
    bbox=im.getchannel('A').getbbox()
    if not bbox: return im
    x0,y0,x1,y1=bbox
    return im.crop((max(0,x0-pad),max(0,y0-pad),min(im.width,x1+pad),min(im.height,y1+pad)))

yeti=trim(chroma(find('*single-cute-yeti*.webp')))
yeti.thumbnail((900,900),Image.LANCZOS); yeti.save(os.path.join(out,'lofi.png'),optimize=True)
# flipped for left movement
yeti.transpose(Image.FLIP_LEFT_RIGHT).save(os.path.join(out,'lofi-left.png'),optimize=True)

props=chroma(find('*game-prop-sprite*.webp'))
W,H=props.size
# approximate quarters, then trim each
names=['igloo','lantern','storm','orb']
bounds=[(0,0.30),(0.30,0.52),(0.52,0.80),(0.80,1.0)]
for name,(a,b) in zip(names,bounds):
    part=trim(props.crop((int(W*a),0,int(W*b),H)),14)
    part.thumbnail((640,640),Image.LANCZOS)
    part.save(os.path.join(out,name+'.png'),optimize=True)
    print(name,part.size)
print('lofi',yeti.size)
# logo 512: bg crop + yeti
logo=bg.crop((650,80,1450,880)).resize((512,512),Image.LANCZOS).convert('RGBA')
y=yeti.copy(); y.thumbnail((430,430),Image.LANCZOS)
logo.alpha_composite(y,((512-y.width)//2,512-y.height-28))
logo.save(os.path.join(out,'logo.png'),optimize=True)
# key art 1280x720 menu / og
ka=bg.resize((1280,720),Image.LANCZOS).convert('RGBA')
y2=yeti.copy(); y2.thumbnail((620,620),Image.LANCZOS)
ka.alpha_composite(y2,(640,70))
ka.convert('RGB').save(os.path.join(out,'keyart.jpg'),quality=90,optimize=True)
print('done')
