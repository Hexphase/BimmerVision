"""Bake the static tile and two small glyph strips; only the resulting art is needed in iDrive."""
import argparse, base64, json, zlib
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument("wordmark", type=Path)
parser.add_argument("semibold_ttf", type=Path)
parser.add_argument("regular_ttf", type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
def pack(image):
    return base64.b64encode(zlib.compress(image.tobytes(), 9)).decode("ascii")

canvas = Image.new("RGB", (384, 256))
draw = ImageDraw.Draw(canvas)
for y in range(canvas.height):
    k = (255 - y) / 255
    draw.line((0, y, 383, y), fill=(int(10+8*k),int(14+10*k),int(20+12*k)))
logo = Image.open(args.wordmark).convert("RGBA")
logo = logo.crop(logo.getbbox())
logo.thumbnail((174, 25), Image.Resampling.LANCZOS)
canvas.paste(logo, (32,33), logo)
draw.line((32,132,352,132), fill=(49,60,72))
small = ImageFont.truetype(str(args.semibold_ttf), 14)
draw.text((32,153), "USB STORAGE", font=small, fill=(159,175,194))
out = {"width":384,"height":256,"background":pack(canvas),"fonts":{}}
for name, file, size in [("status",args.semibold_ttf,29),("space",args.regular_ttf,23)]:
    font=ImageFont.truetype(str(file),size)
    chars=" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.:/-"
    glyphs={};x=0
    for c in chars:
        width=int(max(font.getlength(c),font.getbbox(c)[2])+1)
        glyphs[c]=[x,width,round(font.getlength(c),2)]
        x+=width
    im=Image.new("L",(x,size+10));d=ImageDraw.Draw(im)
    for c,(x0,_,_) in glyphs.items(): d.text((x0,0),c,font=font,fill=255)
    out["fonts"][name]={"width":x,"height":im.height,"glyphs":glyphs,"alpha":pack(im)}
(root/'idrive/src/widget-art/tile.json').write_text(json.dumps(out,separators=(',',':'))+'\n')
