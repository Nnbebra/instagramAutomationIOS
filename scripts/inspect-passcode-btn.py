from PIL import Image
import numpy as np

im = Image.open('C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/unlock_step2.png').convert('L')
arr = np.array(im)
w, h = im.size
print('Image dimensions:', w, h)

# Center column x ~ 621 px (207 pt)
# Let's find white/bright text along x in [400, 842] and y in [1000, 1600]
col = arr[:, 621]
for y in range(800, 1800, 10):
    val = np.mean(arr[y:y+10, 500:742])
    if val > 60:
        print(f"Bright region near y_px={y} (pt={y/3.0:.1f}), val={val:.1f}")
