# -*- coding: utf-8 -*-
"""Vendor raindrop-fx 源码到 src/modules/weather/effects/raindropfx/"""
import io
import os
import shutil

SRC = 'node_modules/raindrop-fx/src'
DST = 'src/modules/weather/effects/raindropfx'

os.makedirs(DST, exist_ok=True)
os.makedirs(os.path.join(DST, 'shader'), exist_ok=True)
os.makedirs(os.path.join(DST, 'assets'), exist_ok=True)

# 拷贝 ts 与 glsl 源文件
for f in os.listdir(SRC):
    fp = os.path.join(SRC, f)
    if os.path.isfile(fp):
        shutil.copy2(fp, os.path.join(DST, f))
for f in os.listdir(os.path.join(SRC, 'shader')):
    shutil.copy2(os.path.join(SRC, 'shader', f), os.path.join(DST, 'shader', f))
# 水滴形状贴图（渲染器资源）
shutil.copy2('node_modules/raindrop-fx/assets/img/raindrop.png', os.path.join(DST, 'assets', 'raindrop.png'))

# 读入 glsl 内容，供内联
glsl_cache = {}
def glsl(name):
    if name not in glsl_cache:
        glsl_cache[name] = io.open(os.path.join(SRC, 'shader', name + '.glsl'), encoding='utf-8').read()
    return glsl_cache[name]

# 逐文件处理：.glsl 导入 → 内联模板字符串；png 导入路径修正
for f in os.listdir(DST):
    if not f.endswith('.ts'):
        continue
    fp = os.path.join(DST, f)
    src = io.open(fp, encoding='utf-8').read()
    changed = False
    # 内联 glsl 导入
    import re
    def repl(m):
        var, name = m.group(1), m.group(2)
        content = glsl(name).replace('\\', '\\\\').replace('`', '\\`').replace('${', '\\${')
        return f'const {var} = `{content}`;'
    new_src = re.sub(r'import (\w+) from "\./shader/([\w-]+)\.glsl";', repl, src)
    if new_src != src:
        src = new_src
        changed = True
    # png 资源路径修正
    if '../assets/img/raindrop.png' in src:
        src = src.replace('../assets/img/raindrop.png', './assets/raindrop.png')
        changed = True
    # index.ts 的 export = 改为 export default
    if f == 'index.ts':
        src = src.replace('export = RaindropFX;', 'export default RaindropFX;')
        changed = True
    if changed:
        io.open(fp, 'w', encoding='utf-8', newline='\n').write(src)
        print('processed', f)

print('vendored to', DST)
