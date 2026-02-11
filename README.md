# Scanned Photo Splitter

Small browser app for splitting one flatbed scanner image (with multiple printed photos on it) into separate files.

## What it does

- Load a scan image (`jpg`, `png`, or `webp`)
- Detect likely photo regions automatically
- Click each detected photo to select it
- Preview selected crops
- Download selected crops or all detected crops as separate JPEG files

## Run it

This project is fully static (no build step).

### Option 1: open directly

Open `index.html` in your browser.

### Option 2: local static server (recommended)

```bash
python3 -m http.server 8000
```

Then open: `http://localhost:8000`

## How to use

1. Click **Scan image** and choose your multi-photo scan.
2. The app auto-runs detection once.
3. If needed, adjust:
   - **Background threshold**: larger values treat more pixels as scanner background.
   - **Minimum area (%)**: filters out small noise regions.
   - **Crop padding**: extra pixels around each extracted photo.
4. Click **Detect Photos** again after changing detection settings.
5. Click inside each yellow box you want to extract (selected boxes turn green).
6. Use **Download Selected** (or **Download All Detected**).

## Detection approach

The app estimates scanner background color from border pixels, builds a foreground mask by color distance, performs a small morphological cleanup, fills enclosed holes, and then finds connected components. Each component becomes one candidate photo crop.

## Notes

- Best results happen when photos are clearly separated from the scanner background.
- If one photo is missed, lower **Minimum area** or lower **Background threshold**, then re-run detection.
- Processing is done locally in your browser; images are not uploaded.
