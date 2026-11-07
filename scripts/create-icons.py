"""Rebuild app icons from the original user-supplied image (requires Pillow)."""
from pathlib import Path
from PIL import Image, ImageOps

root = Path(__file__).resolve().parents[1]
source = Image.open(root / 'assets' / 'icon-source.jpg').convert('RGB')
# Keep the complete supplied artwork; fit non-square replacements without cropping.
icon = ImageOps.pad(source, (512, 512), method=Image.Resampling.LANCZOS, color='white')
icon.save(root / 'assets' / 'icon.png')
icon.save(root / 'assets' / 'icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
