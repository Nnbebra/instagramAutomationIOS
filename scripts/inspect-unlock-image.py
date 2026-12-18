from PIL import Image
import numpy as np

im = Image.open('C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/unlock_04.png').convert('L')
arr = np.array(im)

# Threshold for circle buttons (they are lighter gray, background is darker)
# Let's inspect brightness inside circle vs background
# Background at top: arr[500, 621]
bg = np.mean(arr[500:550, 500:700])
print('Background mean brightness:', bg)

# Button circles have radius around 40 pt -> ~125 px
# Let's find centers for each of the 4 rows and 3 columns
rows_pt = [267, 365, 463, 561]
cols_pt = [115, 207, 300]

print('Precise circle centroid scan:')
keypad = {}
# Row 0: 1, 2, 3
# Row 1: 4, 5, 6
# Row 2: 7, 8, 9
# Row 3: 0 (center only)

layout = [
    [('1', 0, 0), ('2', 0, 1), ('3', 0, 2)],
    [('4', 1, 0), ('5', 1, 1), ('6', 1, 2)],
    [('7', 2, 0), ('8', 2, 1), ('9', 2, 2)],
    [('0', 3, 1)]
]

for row in layout:
    for digit, r_idx, c_idx in row:
        est_x_px = int(cols_pt[c_idx] * 3)
        est_y_px = int(rows_pt[r_idx] * 3)
        # Scan a window of +/- 120 px around est
        window = arr[est_y_px - 100 : est_y_px + 100, est_x_px - 100 : est_x_px + 100]
        # Binarize with threshold
        mask = window > (bg + 15)
        if np.sum(mask) > 100:
            cy, cx = np.where(mask)
            true_y_px = est_y_px - 100 + int(np.mean(cy))
            true_x_px = est_x_px - 100 + int(np.mean(cx))
            true_x_pt = round(true_x_px / 3.0, 1)
            true_y_pt = round(true_y_px / 3.0, 1)
            keypad[digit] = (true_x_pt, true_y_pt)
            print(f"Digit '{digit}': x_px={true_x_px}, y_px={true_y_px} -> pt: ({true_x_pt}, {true_y_pt})")
        else:
            print(f"Digit '{digit}': NOT FOUND in window around ({est_x_px}, {est_y_px})")

print("\nExact Keypad Map for iPhone 7 Plus:")
print(keypad)
