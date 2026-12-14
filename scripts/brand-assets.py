
"""易书（Yishu）品牌图标生成器。

源图：assets/brand/ 下的两张 2048×2048 成图
  - 826290be-....webp = 深炭黑底主图标（dark）
  - d90c57ca-....webp = 浅宣纸米白底配套图标（light）

产物：
  assets/brand/  —— 跨端复用的规范位图（ico / png / PWA / 应用内 data URI 源）
  mobile/android/app/src/main/res/mipmap-*/ —— 传统图标 + 自适应前景
  mobile/android/app/src/main/res/drawable*/splash.png —— 启动页

跑法：python scripts/brand-assets.py
"""
import base64
import io
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAND = os.path.join(ROOT, "assets", "brand")
DARK_SRC = os.path.join(BRAND, "826290be-f36d-4cad-94ee-b7bb39d5e69d.webp")
LIGHT_SRC = os.path.join(BRAND, "d90c57ca-1e23-4957-8e7d-ec993b2dddef.webp")
ANDROID_RES = os.path.join(ROOT, "mobile", "android", "app", "src", "main", "res")

ADAPTIVE_BG = (30, 36, 43)          # #1E242B  规范要求的自适应背景色
ADAPTIVE_SAFE = 0.62                # 前景图形占画布比例，落在 66.7% 安全区内
BG_TOLERANCE = 8                    # 源图背景是近乎纯色（实测边界最大偏差 6）

dark = Image.open(DARK_SRC).convert("RGB")
light = Image.open(LIGHT_SRC).convert("RGB")


def flatten_background(img, target, tolerance=BG_TOLERANCE):
    """把与角点色差在容差内的背景像素刷成目标色，消除自适应图标里的方块接缝。"""
    img = img.copy()
    corner = img.getpixel((2, 2))
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if max(abs(r - corner[0]), abs(g - corner[1]), abs(b - corner[2])) <= tolerance:
                px[x, y] = target
    return img


def content_box(img, tolerance=18):
    corner = img.getpixel((2, 2))
    px = img.load()
    w, h = img.size
    minx, miny, maxx, maxy = w, h, 0, 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = px[x, y]
            if max(abs(r - corner[0]), abs(g - corner[1]), abs(b - corner[2])) > tolerance:
                minx = min(minx, x); maxx = max(maxx, x)
                miny = min(miny, y); maxy = max(maxy, y)
    return (minx, miny, maxx, maxy)


DARK_BOX = content_box(dark)
LIGHT_BOX = content_box(light)


def cropped_mark(img, box, margin_frac=0.04, flat_to=None):
    w, h = img.size
    mx = int((box[2] - box[0]) * margin_frac)
    my = int((box[3] - box[1]) * margin_frac)
    box = (max(0, box[0] - mx), max(0, box[1] - my), min(w, box[2] + mx), min(h, box[3] + my))
    out = img.crop(box)
    if flat_to is not None:
        out = flatten_background(out, flat_to)
    return out


def fit_square(mark, canvas_px, ratio, bg):
    """把 mark 等比缩放到 canvas 的 ratio 比例并居中铺在 bg 上。"""
    canvas = Image.new("RGB", (canvas_px, canvas_px), bg)
    mw, mh = mark.size
    target = int(canvas_px * ratio)
    scale = min(target / mw, target / mh)
    size = (max(1, int(mw * scale)), max(1, int(mh * scale)))
    resized = mark.resize(size, Image.LANCZOS)
    canvas.paste(resized, ((canvas_px - size[0]) // 2, (canvas_px - size[1]) // 2))
    return canvas


def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, optimize=True)
    return path


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    mode = "wb" if isinstance(data, bytes) else "w"
    with open(path, mode, **({} if isinstance(data, bytes) else {"encoding": "utf-8"})) as fh:
        fh.write(data)


# ---------------- 规范源位图 ----------------
save(dark, os.path.join(BRAND, "yishu-icon-dark.png"))
save(light, os.path.join(BRAND, "yishu-icon-light.png"))

ICO_SIZES = [(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
dark.resize((256, 256), Image.LANCZOS).save(
    os.path.join(BRAND, "icon.ico"), format="ICO", sizes=ICO_SIZES
)
save(dark.resize((256, 256), Image.LANCZOS), os.path.join(BRAND, "icon-256.png"))
save(dark.resize((32, 32), Image.LANCZOS), os.path.join(BRAND, "tray.png"))
save(dark.resize((64, 64), Image.LANCZOS), os.path.join(BRAND, "tray@2x.png"))

dark.resize((48, 48), Image.LANCZOS).save(
    os.path.join(BRAND, "favicon.ico"), format="ICO", sizes=[(16, 16), (32, 32), (48, 48)]
)
save(dark.resize((32, 32), Image.LANCZOS), os.path.join(BRAND, "favicon.png"))
save(light.resize((180, 180), Image.LANCZOS), os.path.join(BRAND, "apple-touch-icon.png"))
# PWA 图标按规范留 safe zone（maskable），图形收进 80% 以内
save(fit_square(cropped_mark(dark, DARK_BOX, 0.02, (30, 36, 43)), 192, 0.80, ADAPTIVE_BG),
     os.path.join(BRAND, "icon-192.png"))
save(fit_square(cropped_mark(dark, DARK_BOX, 0.02, (30, 36, 43)), 512, 0.80, ADAPTIVE_BG),
     os.path.join(BRAND, "icon-512.png"))

# ---------------- 应用内主题双版（128px，data URI 源） ----------------
save(light.resize((128, 128), Image.LANCZOS), os.path.join(BRAND, "in-app-light.png"))
save(dark.resize((128, 128), Image.LANCZOS), os.path.join(BRAND, "in-app-dark.png"))


def data_uri(path):
    with open(path, "rb") as fh:
        return "data:image/png;base64," + base64.b64encode(fh.read()).decode("ascii")


dark_uri = data_uri(os.path.join(BRAND, "in-app-dark.png"))
light_uri = data_uri(os.path.join(BRAND, "in-app-light.png"))
ts = (
    "/* 由 scripts/brand-assets.py 生成，请勿手改。 */\n"
    "/** 易书品牌图形的内联数据 URI：插件跑在宿主里，不能请求外部静态路径。 */\n"
    f'export const BRAND_LOGO_DARK = "{dark_uri}";\n'
    f'export const BRAND_LOGO_LIGHT = "{light_uri}";\n'
)
write(os.path.join(ROOT, "src", "yanfield", "components", "brand", "brand-assets.ts"), ts)

# ---------------- 根 icon.svg（DSH 插件图标 / standalone 标签页） ----------------
svg_inner = data_uri(os.path.join(BRAND, "icon-256.png"))
write(
    os.path.join(ROOT, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256" '
    'role="img" aria-label="易书 Yishu">\n'
    '  <title>易书 Yishu</title>\n'
    f'  <image width="256" height="256" href="{svg_inner}" />\n'
    "</svg>\n",
)

# ---------------- Android ----------------
DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}
mark_dark = cropped_mark(dark, DARK_BOX, 0.04, ADAPTIVE_BG)
mark_light = cropped_mark(light, LIGHT_BOX, 0.04, (250, 247, 239))

for density, (legacy_px, adaptive_px) in DENSITIES.items():
    base = os.path.join(ANDROID_RES, "mipmap-" + density)
    save(dark.resize((legacy_px, legacy_px), Image.LANCZOS), os.path.join(base, "ic_launcher.png"))
    save(dark.resize((legacy_px, legacy_px), Image.LANCZOS), os.path.join(base, "ic_launcher_round.png"))
    save(fit_square(mark_dark, adaptive_px, ADAPTIVE_SAFE, ADAPTIVE_BG),
         os.path.join(base, "ic_launcher_foreground.png"))

write(
    os.path.join(ANDROID_RES, "values", "ic_launcher_background.xml"),
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
    '    <color name="ic_launcher_background">#1E242B</color>\n</resources>\n',
)

# ---------------- Android 启动页 ----------------
SPLASHES = {
    "drawable/splash.png": (480, 320),
    "drawable-land-mdpi/splash.png": (480, 320),
    "drawable-land-hdpi/splash.png": (800, 480),
    "drawable-land-xhdpi/splash.png": (1280, 720),
    "drawable-land-xxhdpi/splash.png": (1600, 960),
    "drawable-land-xxxhdpi/splash.png": (1920, 1280),
    "drawable-port-mdpi/splash.png": (320, 480),
    "drawable-port-hdpi/splash.png": (480, 800),
    "drawable-port-xhdpi/splash.png": (720, 1280),
    "drawable-port-xxhdpi/splash.png": (960, 1600),
    "drawable-port-xxxhdpi/splash.png": (1280, 1920),
}
PAPER = (250, 247, 239)
for rel, (w, h) in SPLASHES.items():
    canvas = Image.new("RGB", (w, h), PAPER)
    side = int(min(w, h) * 0.22)
    mark = mark_light.resize((side, side), Image.LANCZOS)
    canvas.paste(mark, ((w - side) // 2, (h - side) // 2))
    save(canvas, os.path.join(ANDROID_RES, rel))

print("brand assets generated")
print("dark_box", DARK_BOX, "light_box", LIGHT_BOX)
print("icon.svg bytes", os.path.getsize(os.path.join(ROOT, "icon.svg")))
print("brand-assets.ts bytes", os.path.getsize(os.path.join(ROOT, "src", "yanfield", "components", "brand", "brand-assets.ts")))
