from PIL import Image, ImageDraw

def build_icon(size: int) -> Image.Image:
    s = 4
    n = size * s
    img = Image.new("RGBA", (n, n), (30, 58, 95, 255))
    d = ImageDraw.Draw(img)
    pad = int(n * 0.22)
    d.rounded_rectangle(
        [pad, int(n * 0.17), n - pad, int(n * 0.83)],
        radius=int(n * 0.06),
        fill=(244, 241, 234, 255),
        outline=(217, 164, 65, 255),
        width=max(2, int(n * 0.03)),
    )
    crown = [
        (n * 0.32, n * 0.60),
        (n * 0.37, n * 0.39),
        (n * 0.50, n * 0.49),
        (n * 0.63, n * 0.39),
        (n * 0.68, n * 0.60),
    ]
    d.polygon(crown, fill=(217, 164, 65, 255), outline=(146, 102, 26, 255))
    d.rounded_rectangle(
        [int(n * 0.33), int(n * 0.65), int(n * 0.67), int(n * 0.70)],
        radius=int(n * 0.02),
        fill=(30, 58, 95, 255),
    )
    return img.resize((size, size), Image.LANCZOS)

build_icon(192).save("icon-192.png")
build_icon(512).save("icon-512.png")
build_icon(180).save("apple-touch-icon.png")
print("PNG ikonok kész.")