#!/usr/bin/env python3
"""Inline CSS/JS/assets into one playable HTML file for easy sharing."""
import base64, mimetypes, os, re
root = os.path.expanduser('~/workspace/clay-lofi-aurora-relay')
html = open(os.path.join(root, 'index.html')).read()
css = open(os.path.join(root, 'style.css')).read()
js = open(os.path.join(root, 'game.js')).read()
sim_js = open(os.path.join(root, 'sim.js')).read()

def datauri(rel):
    p = os.path.join(root, rel)
    mime = mimetypes.guess_type(p)[0] or 'application/octet-stream'
    return f"data:{mime};base64," + base64.b64encode(open(p, 'rb').read()).decode()

# assets referenced from HTML
for rel in sorted(set(re.findall(r'assets/[\w.-]+', html))):
    html = html.replace(rel, datauri(rel))
# assets referenced from JS: 'assets/'+n+'.png' pattern -> inject map
assets = {}
for n in ['bg.jpg','lofi.png','lofi-left.png','igloo.png','lantern.png','storm.png','orb.png']:
    assets[n] = datauri('assets/' + n)
js, n_sub = re.subn(r"i\.src\s*=\s*'assets/'\s*\+\s*n\s*\+\s*\(n\s*===\s*'bg'\s*\?\s*'\.jpg'\s*:\s*'\.png'\);",
                    "i.src = window.__ASSETS[n + (n === 'bg' ? '.jpg' : '.png')];", js)
assert n_sub == 1, 'asset src pattern not found in game.js'
inject = '<script>window.__ASSETS=' + repr(assets).replace("'", '"') + ';</script>'
html = html.replace('<link rel="stylesheet" href="style.css">',
                    '<style>' + css + '</style>')
html = html.replace('<script src="sim.js"></script>',
                    '<script>' + sim_js + '</script>')
html = html.replace('<script src="game.js"></script>',
                    inject + '<script>' + js + '</script>')
out = os.path.join(root, 'dist/aurora-relay-standalone.html')
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, 'w').write(html)
print(out, round(os.path.getsize(out)/1048576, 2), 'MB')
