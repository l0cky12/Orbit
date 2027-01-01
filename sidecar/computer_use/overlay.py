"""How a desktop session looks. One color paints the border, the bot's pointer and the pill."""

import math
import re

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

DEFAULT_COLOR = "#8a42ff"
PILL = (208, 38)
KEY_ROOM = 34  # The Stop button grows by this much when it names its key.
QUIET_SECONDS = 1.0  # Hands-free waits this long after you last clicked, typed or held a button before it looks again.
BORDER_FADE_SECONDS = 0.5
FADE_SECONDS = 0.35
HOLD_SECONDS = {"Done": 1.4, "Stopped": 0.7}  # How long the pill shows its last word.
DARK = (23, 24, 28)
WHITE = (255, 255, 255)
SMOOTH = 4  # Shapes are drawn this much larger, then reduced.
# An arrow without a tail, in a 27 x 30 box. The rounded outline reaches the tip at (1.5, 1.5).
ARROW = ((4, 4), (23.5, 13.2), (15, 16.4), (11.2, 25))


def parse_color(value):
    if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return value.lower()
    return DEFAULT_COLOR


def rgb(color):
    return tuple(bytes.fromhex(color[1:]))


def ink(color):
    """White, or near-black on a color too light for white to show."""
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (v / 255 for v in rgb(color))]
    light = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    return WHITE if 1.05 / (light + 0.05) >= 2 else DARK


def ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def path(start, end, t):
    """A point on a slightly curved way from start to end. t runs from 0 to 1."""
    e = ease(t)
    dx, dy = end[0] - start[0], end[1] - start[1]
    bow = math.sin(math.pi * e) * 0.08 * (1 if dx < 0 else -1)
    return round(start[0] + dx * e - dy * bow), round(start[1] + dy * e + dx * bow)


def border_reach(size):
    """How far the border's fade extends from the edge, in pixels."""
    return min(round(min(size) * 0.16), 220)


def border(size, color):
    """Solid at the screen edge, then a soft fade to nothing toward the middle."""
    width, height = size
    reach, unit = border_reach(size), min(size) / 625

    def line(length, spread, softness):
        out = Image.new("L", (length, 1), 255)
        for i in range(min(reach, length)):
            inside = 0.5 * (1 + math.erf(((i + 0.5) / unit - spread) / (softness * math.sqrt(2))))
            # The last pixels ease to exactly nothing, so the fade has no visible end.
            inside = 1 - (1 - inside) * ease((reach - i) / (reach * 0.4))
            for at in {i, length - 1 - i}:
                out.putpixel((at, 0), min(out.getpixel((at, 0)), round(255 * inside)))
        return out

    clear = Image.new("L", size, 255)
    for strength, spread, softness in ((0.7, 2, 8), (0.5, 6, 28), (0.28, 4, 55)):
        across = line(width, spread, softness).resize(size, Image.Resampling.NEAREST)
        down = line(height, spread, softness).rotate(90, expand=True).resize(size, Image.Resampling.NEAREST)
        covered = ImageChops.multiply(across, down)
        clear = ImageChops.multiply(clear, covered.point([round(255 * (1 - strength) + v * strength) for v in range(256)]))
    solid = max(3, round(3 * unit))
    alpha = Image.new("L", size, 255)
    if width > 2 * solid and height > 2 * solid:
        middle = (solid, solid, width - solid, height - solid)
        alpha.paste(ImageChops.invert(clear).crop(middle), middle)
    image = Image.new("RGBA", size, rgb(color))
    image.putalpha(alpha)
    return image


def _canvas(width, height, scale):
    image = Image.new("RGBA", (round(width * scale * SMOOTH), round(height * scale * SMOOTH)))
    return image, ImageDraw.Draw(image), scale * SMOOTH


def _reduce(image):
    # Reduce premultiplied color, or clear pixels would darken the edges.
    size = image.width // SMOOTH, image.height // SMOOTH
    return image.convert("RGBa").resize(size, Image.Resampling.BOX).convert("RGBA")


def _round_line(draw, points, width, fill, closed=False):
    points = [*points, points[0]] if closed else points
    draw.line(points, fill=fill, width=round(width))
    for x, y in points:
        draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=fill)


def arrow(color, scale=1.0):
    """The pointer and its hotspot."""
    image, draw, unit = _canvas(30, 34, scale)
    points = [(x * unit, y * unit) for x, y in ARROW]

    def shape(target, stroke, fill):
        target.polygon(points, fill=fill)
        _round_line(target, points, stroke * unit, fill, closed=True)

    shape(draw, 7, (0, 0, 0, 90))
    shadow = image.filter(ImageFilter.GaussianBlur(1.5 * unit))
    image = Image.new("RGBA", image.size)
    image.paste(shadow, (0, round(1.5 * unit)))
    draw = ImageDraw.Draw(image)
    shape(draw, 7, ink(color))
    shape(draw, 2.6, rgb(color))
    return _reduce(image), (round(1.5 * scale), round(1.5 * scale))


def ripple(color, t, scale=1.0):
    """The ring that spreads from a click. t runs from 0 to 1."""
    image, draw, unit = _canvas(44, 44, scale)
    radius = (4 + 16 * (1 - (1 - t) ** 3)) * unit
    middle = 22 * unit
    draw.ellipse((middle - radius, middle - radius, middle + radius, middle + radius),
                 outline=(*rgb(color), round(230 * (1 - t))), width=max(1, round(2.5 * unit)))
    return _reduce(image)


def mark(color, done=False, scale=1.0):
    """The dot at the start of the pill, or a check once the task is done."""
    image, draw, unit = _canvas(16, 16, scale)
    if done:
        draw.ellipse((0, 0, 16 * unit - 1, 16 * unit - 1), fill=rgb(color))
        check = [(x * unit, y * unit) for x, y in ((4.8, 8.3), (7, 10.4), (11.2, 5.8))]
        _round_line(draw, check, 1.8 * unit, ink(color))
    else:
        draw.ellipse((4 * unit, 4 * unit, 12 * unit, 12 * unit), fill=rgb(color))
    return _reduce(image)


def glyph(name, color=WHITE, scale=1.0):
    image, draw, unit = _canvas(12, 12, scale)
    if name == "Stop":
        draw.rounded_rectangle((1 * unit, 1 * unit, 11 * unit - 1, 11 * unit - 1), 2.4 * unit, fill=color)
    elif name == "Pause":
        for x in (1.5, 7.5):
            draw.rounded_rectangle((x * unit, 1 * unit, (x + 3) * unit - 1, 11 * unit - 1), 1 * unit, fill=color)
    else:
        points = [(x * unit, y * unit) for x, y in ((3, 2), (10, 6), (3, 10))]
        draw.polygon(points, fill=color)
        _round_line(draw, points, 1.4 * unit, color, closed=True)
    return _reduce(image)


def pill_size(key=None):
    return PILL[0] + (KEY_ROOM if key else 0), PILL[1]


def button_boxes(names, key=None):
    """Round buttons from the right edge of the pill, in unscaled pixels. The last one, Stop, can name its key."""
    width, height = pill_size(key)
    room = KEY_ROOM if key else 0
    return {name: (width - 5 - 28 - 32 * i - room, 5, width - 5 - 32 * i - (room if i else 0), height - 5)
            for i, name in enumerate(reversed(names))}


def _font(scale, size=13):
    for name in ("seguisb.ttf", "Inter-SemiBold.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, round(size * scale))
        except OSError:
            pass
    return ImageFont.load_default(round(size * scale))


def pill(text, color, buttons=(), *, done=False, hover=None, disabled=(), scale=1.0, key=None):
    image, draw, unit = _canvas(*pill_size(key), scale)
    width, height = image.size
    draw.rounded_rectangle((0, 0, width - 1, height - 1), height / 2, fill=(58, 60, 67))
    edge = max(1, round(unit))
    draw.rounded_rectangle((edge, edge, width - 1 - edge, height - 1 - edge), height / 2 - edge, fill=DARK)
    boxes = button_boxes(buttons, key)
    for name, box in boxes.items():
        if name not in disabled:
            draw.rounded_rectangle([v * unit for v in box], 14 * unit, fill=WHITE if name == hover else (62, 63, 68))
    image = _reduce(image)

    def place(part, x, y):
        image.alpha_composite(part, (round(x * scale), round(y * scale)))

    place(mark(color, done, scale), 13, 11)
    for name, (left, top, _, _) in boxes.items():
        shade = (92, 94, 101) if name in disabled else DARK if name == hover else WHITE
        place(glyph(name, shade, scale), left + 8, top + 8)
        if key and name == "Stop":
            ImageDraw.Draw(image).text((round((left + 27) * scale), image.height / 2), key, font=_font(scale, 12), fill=shade, anchor="lm")
    font = _font(scale)
    room = (min((box[0] for box in boxes.values()), default=pill_size(key)[0] - 13) - 38 - 6) * scale
    if font.getlength(text) > room:
        while text and font.getlength(text + "…") > room:
            text = text[:-1]
        text = text.rstrip() + "…"
    ImageDraw.Draw(image).text((round(38 * scale), image.height / 2), text, font=font, fill=(245, 246, 248), anchor="lm")
    return image


def pill_shadow(scale=1.0, key=None):
    """The shadow under the pill, with 24 unscaled pixels around it."""
    width, height = (round((v + 48) * scale) for v in pill_size(key))
    image = Image.new("RGBA", (width, height))
    box = (24 * scale, 30 * scale, width - 24 * scale, height - 18 * scale)
    ImageDraw.Draw(image).rounded_rectangle(box, 19 * scale, fill=(0, 0, 0, 90))
    return image.filter(ImageFilter.GaussianBlur(8 * scale))


def app_name(title):
    """The program in a window title: "Notes.txt - Notepad" gives "Notepad"."""
    return re.split(r"\s[-–—]\s", title.strip())[-1].strip()


DOING = {"type": "Typing in", "focus": "Opening", "key": "Pressing keys in", "scroll": "Scrolling in", "click": "Clicking in",
         "doubleClick": "Clicking in", "rightClick": "Clicking in", "drag": "Dragging in"}


def step(action, title):
    """What the bot does, and in which window. A browser window has the title of its tab."""
    title = (title or "").strip()
    return f"{DOING.get(action['kind'], 'Using')} {title}" if title else "Working"


def caption(action, title):
    """The same, short enough for the pill."""
    return step(action, app_name(title or ""))
