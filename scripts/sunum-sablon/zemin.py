from pathlib import Path

import fitz
import numpy as np
from PIL import Image, ImageFilter


DESTINATION = Path(__file__).resolve().parent
SOURCE = DESTINATION.parents[1] / 'plan' / 'kartlar' / 'F-59-sablon.pdf'
WIDTH, HEIGHT = 1920, 1080

# Coordinates are in the organizer PDF's 960 × 540 point space. Cover all
# lettering, borders and shadows, preserving the original footer artwork.
BODY = {
    14: [(53, 56, 269, 86), (45, 189, 806, 266), (45, 255, 309, 319), (52, 320, 315, 351), (765, 487, 910, 515)],
    21: [(53, 56, 264, 86), (44, 161, 120, 248), (52, 246, 789, 286), (51, 282, 139, 328), (54, 339, 216, 370), (765, 487, 910, 515)],
    15: [(52, 54, 370, 136), (45, 160, 913, 179), (44, 173, 259, 277), (329, 173, 502, 277), (614, 173, 816, 277), (51, 438, 303, 466), (765, 487, 910, 515)],
    19: [(53, 56, 365, 190), (50, 209, 181, 292), (476, 56, 909, 502), (765, 487, 910, 515)],
    6: [(54, 56, 495, 137), (52, 151, 401, 227), (52, 237, 385, 312), (431, 148, 913, 456), (533, 487, 910, 515)],
    9: [(53, 56, 321, 135), (47, 148, 913, 367), (54, 432, 654, 464), (526, 487, 910, 515)],
    3: [(52, 54, 914, 243), (45, 269, 914, 385), (54, 436, 395, 466), (549, 487, 910, 515)],
}
ARC = {
    2: [(53, 145, 438, 179), (47, 176, 350, 253), (50, 253, 385, 299), (50, 299, 453, 355)],
    13: [(51, 175, 255, 201), (46, 203, 388, 280), (50, 283, 459, 325)],
    11: [(52, 123, 342, 154), (45, 156, 349, 231), (52, 233, 463, 274), (46, 293, 916, 391)],
    10: [(51, 52, 514, 162), (49, 161, 291, 210), (46, 217, 917, 382)],
}


def clean_plate(pdf, masks, name, soften=False):
    pixels = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    available = np.zeros((HEIGHT, WIDTH), dtype=bool)
    for number, boxes in masks.items():
        page = pdf[number - 1].get_pixmap(matrix=fitz.Matrix(2, 2))
        raw = np.frombuffer(page.samples, dtype=np.uint8).reshape(HEIGHT, WIDTH, 3)
        clean = ~available
        for x0, y0, x1, y1 in boxes:
            clean[2*y0:2*y1, 2*x0:2*x1] = False
        pixels[clean] = raw[clean]
        available |= clean

    # The shared title and note positions leave only narrow blank strips.
    # Interpolate from the observed gradient above and below those strips.
    for x in np.flatnonzero(~available.all(axis=0)):
        known = np.flatnonzero(available[:, x])
        missing = np.flatnonzero(~available[:, x])
        for channel in range(3):
            pixels[missing, x, channel] = np.rint(np.interp(missing, known, pixels[known, x, channel]))

    if (pixels[:900] > 148).any():
        raise ValueError(f'{name}: şablon içeriği zemin üzerinde kalmış')

    image = Image.fromarray(pixels)
    if soften:
        # Blend the interpolated purple light. Keep the arc and logo untouched.
        opacity = np.clip((900 - np.arange(HEIGHT)) / 90, 0, 1)
        fade = Image.fromarray(np.broadcast_to((255 * opacity).astype(np.uint8)[:, None], (HEIGHT, WIDTH)))
        image = Image.composite(image.filter(ImageFilter.GaussianBlur(8)), image, fade)
    image.save(DESTINATION / name, optimize=True)
    print(f'{name}: örnekleme alanı %{100 * available.mean():.2f}')


with fitz.open(SOURCE) as pdf:
    clean_plate(pdf, BODY, 'zemin.png')
    clean_plate(pdf, ARC, 'zemin-yay.png', soften=True)
