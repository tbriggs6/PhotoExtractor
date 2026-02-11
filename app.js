"use strict";

const MAX_DETECTION_DIMENSION = 1600;
const PREVIEW_MAX_WIDTH = 220;
const PREVIEW_MAX_HEIGHT = 170;

const state = {
  objectUrl: null,
  loadedFileName: "scan",
  sourceCanvas: null,
  sourceContext: null,
  originalWidth: 0,
  originalHeight: 0,
  displayScale: 1,
  detectScale: 1,
  detectWidth: 0,
  detectHeight: 0,
  labelMap: null,
  components: [],
  componentByLabel: new Map(),
  selectedComponentIds: new Set(),
};

const elements = {
  fileInput: document.getElementById("fileInput"),
  detectButton: document.getElementById("detectButton"),
  clearSelectionButton: document.getElementById("clearSelectionButton"),
  thresholdInput: document.getElementById("thresholdInput"),
  thresholdOutput: document.getElementById("thresholdOutput"),
  minAreaInput: document.getElementById("minAreaInput"),
  minAreaOutput: document.getElementById("minAreaOutput"),
  paddingInput: document.getElementById("paddingInput"),
  paddingOutput: document.getElementById("paddingOutput"),
  downloadSelectedButton: document.getElementById("downloadSelectedButton"),
  downloadAllButton: document.getElementById("downloadAllButton"),
  statusText: document.getElementById("statusText"),
  imageCanvas: document.getElementById("imageCanvas"),
  selectionCount: document.getElementById("selectionCount"),
  extractList: document.getElementById("extractList"),
};

window.addEventListener("DOMContentLoaded", initializeApp);
window.addEventListener("resize", handleResize);

function initializeApp() {
  elements.fileInput.addEventListener("change", handleFileSelection);
  elements.detectButton.addEventListener("click", detectPhotos);
  elements.clearSelectionButton.addEventListener("click", clearSelections);
  elements.imageCanvas.addEventListener("click", handleCanvasClick);
  elements.downloadSelectedButton.addEventListener("click", downloadSelected);
  elements.downloadAllButton.addEventListener("click", downloadAllDetected);

  elements.thresholdInput.addEventListener("input", () => {
    elements.thresholdOutput.textContent = elements.thresholdInput.value;
  });

  elements.minAreaInput.addEventListener("input", () => {
    elements.minAreaOutput.textContent = `${elements.minAreaInput.value}%`;
  });

  elements.paddingInput.addEventListener("input", () => {
    elements.paddingOutput.textContent = elements.paddingInput.value;
    if (state.selectedComponentIds.size > 0) {
      renderExtractList();
    }
  });

  updateButtonStates();
}

async function handleFileSelection(event) {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  try {
    setStatus("Loading image...");
    const image = await loadFileAsImage(file);
    setupSourceCanvas(image);
    state.loadedFileName = stripExtension(file.name) || "scan";
    clearDetectedRegions();
    updateDisplayCanvasSize();
    renderCanvas();
    updateButtonStates();
    setStatus("Image loaded. Detecting photos...");
    detectPhotos();
  } catch (error) {
    setStatus(`Could not load image: ${error.message}`);
  }
}

function loadFileAsImage(file) {
  return new Promise((resolve, reject) => {
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }

    const objectUrl = URL.createObjectURL(file);
    state.objectUrl = objectUrl;

    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Image decoding failed."));
    image.src = objectUrl;
  });
}

function setupSourceCanvas(image) {
  const sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = image.naturalWidth;
  sourceCanvas.height = image.naturalHeight;

  const context = sourceCanvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);

  state.sourceCanvas = sourceCanvas;
  state.sourceContext = context;
  state.originalWidth = sourceCanvas.width;
  state.originalHeight = sourceCanvas.height;
}

function detectPhotos() {
  if (!state.sourceCanvas) {
    return;
  }

  setStatus("Detecting photo regions...");

  const threshold = Number.parseFloat(elements.thresholdInput.value);
  const minimumAreaPercent = Number.parseFloat(elements.minAreaInput.value);

  const maxDimension = Math.max(state.originalWidth, state.originalHeight);
  const detectScale = Math.min(1, MAX_DETECTION_DIMENSION / maxDimension);
  const detectWidth = Math.max(1, Math.round(state.originalWidth * detectScale));
  const detectHeight = Math.max(1, Math.round(state.originalHeight * detectScale));

  const detectionCanvas = document.createElement("canvas");
  detectionCanvas.width = detectWidth;
  detectionCanvas.height = detectHeight;

  const detectionContext = detectionCanvas.getContext("2d", { willReadFrequently: true });
  detectionContext.drawImage(
    state.sourceCanvas,
    0,
    0,
    state.originalWidth,
    state.originalHeight,
    0,
    0,
    detectWidth,
    detectHeight,
  );

  const imageData = detectionContext.getImageData(0, 0, detectWidth, detectHeight).data;
  const backgroundColor = estimateBackgroundColor(imageData, detectWidth, detectHeight);

  let mask = createForegroundMask(imageData, detectWidth, detectHeight, backgroundColor, threshold);
  mask = closeMask(mask, detectWidth, detectHeight, 1);
  fillHoles(mask, detectWidth, detectHeight);

  const minAreaPixels = Math.max(
    50,
    Math.floor((detectWidth * detectHeight * minimumAreaPercent) / 100),
  );

  const { components, labels } = findConnectedComponents(mask, detectWidth, detectHeight, minAreaPixels);
  const mappedComponents = remapComponentsToSource(components, detectScale);
  const sortedComponents = sortComponentsTopLeft(mappedComponents);

  state.detectScale = detectScale;
  state.detectWidth = detectWidth;
  state.detectHeight = detectHeight;
  state.labelMap = labels;
  state.components = sortedComponents.map((component, index) => ({
    ...component,
    id: index,
    displayIndex: index + 1,
  }));
  state.componentByLabel = new Map(state.components.map((component) => [component.label, component]));
  state.selectedComponentIds.clear();

  renderCanvas();
  renderExtractList();
  updateButtonStates();

  if (state.components.length === 0) {
    setStatus("No photo regions detected. Increase threshold or decrease minimum area, then detect again.");
    return;
  }

  setStatus(`Detected ${state.components.length} photo region(s). Click a region to extract it.`);
}

function estimateBackgroundColor(pixelData, width, height) {
  const histogramR = new Uint32Array(256);
  const histogramG = new Uint32Array(256);
  const histogramB = new Uint32Array(256);
  const step = Math.max(1, Math.floor(Math.min(width, height) / 300));

  const samplePoint = (x, y) => {
    const index = (y * width + x) * 4;
    histogramR[pixelData[index]] += 1;
    histogramG[pixelData[index + 1]] += 1;
    histogramB[pixelData[index + 2]] += 1;
  };

  for (let x = 0; x < width; x += step) {
    samplePoint(x, 0);
    samplePoint(x, height - 1);
  }
  for (let y = 0; y < height; y += step) {
    samplePoint(0, y);
    samplePoint(width - 1, y);
  }

  return {
    r: findMode(histogramR),
    g: findMode(histogramG),
    b: findMode(histogramB),
  };
}

function findMode(histogram) {
  let bestIndex = 0;
  let bestValue = histogram[0];

  for (let i = 1; i < histogram.length; i += 1) {
    if (histogram[i] > bestValue) {
      bestValue = histogram[i];
      bestIndex = i;
    }
  }

  return bestIndex;
}

function createForegroundMask(pixelData, width, height, backgroundColor, threshold) {
  const totalPixels = width * height;
  const mask = new Uint8Array(totalPixels);
  const thresholdSquared = threshold * threshold;

  for (let pixelIndex = 0; pixelIndex < totalPixels; pixelIndex += 1) {
    const base = pixelIndex * 4;
    const deltaR = pixelData[base] - backgroundColor.r;
    const deltaG = pixelData[base + 1] - backgroundColor.g;
    const deltaB = pixelData[base + 2] - backgroundColor.b;
    const distanceSquared = deltaR * deltaR + deltaG * deltaG + deltaB * deltaB;
    if (distanceSquared > thresholdSquared) {
      mask[pixelIndex] = 1;
    }
  }

  return mask;
}

function closeMask(mask, width, height, iterations) {
  let output = mask;
  for (let i = 0; i < iterations; i += 1) {
    output = dilate3x3(output, width, height);
  }
  for (let i = 0; i < iterations; i += 1) {
    output = erode3x3(output, width, height);
  }
  return output;
}

function dilate3x3(mask, width, height) {
  const output = new Uint8Array(mask.length);

  for (let y = 0; y < height; y += 1) {
    const yStart = Math.max(0, y - 1);
    const yEnd = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const xStart = Math.max(0, x - 1);
      const xEnd = Math.min(width - 1, x + 1);
      let value = 0;

      for (let ny = yStart; ny <= yEnd && value === 0; ny += 1) {
        const rowOffset = ny * width;
        for (let nx = xStart; nx <= xEnd; nx += 1) {
          if (mask[rowOffset + nx] === 1) {
            value = 1;
            break;
          }
        }
      }

      output[y * width + x] = value;
    }
  }

  return output;
}

function erode3x3(mask, width, height) {
  const output = new Uint8Array(mask.length);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const outputIndex = y * width + x;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        output[outputIndex] = 0;
        continue;
      }

      let allForeground = 1;
      for (let ny = y - 1; ny <= y + 1 && allForeground === 1; ny += 1) {
        const rowOffset = ny * width;
        for (let nx = x - 1; nx <= x + 1; nx += 1) {
          if (mask[rowOffset + nx] === 0) {
            allForeground = 0;
            break;
          }
        }
      }

      output[outputIndex] = allForeground;
    }
  }

  return output;
}

function fillHoles(mask, width, height) {
  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  const enqueueBackground = (x, y) => {
    const index = y * width + x;
    if (mask[index] === 0 && visited[index] === 0) {
      visited[index] = 1;
      queue[tail] = index;
      tail += 1;
    }
  };

  for (let x = 0; x < width; x += 1) {
    enqueueBackground(x, 0);
    enqueueBackground(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    enqueueBackground(0, y);
    enqueueBackground(width - 1, y);
  }

  while (head < tail) {
    const current = queue[head];
    head += 1;
    const x = current % width;
    const y = (current - x) / width;

    for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
      const rowOffset = ny * width;
      for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
        const neighbor = rowOffset + nx;
        if (mask[neighbor] === 0 && visited[neighbor] === 0) {
          visited[neighbor] = 1;
          queue[tail] = neighbor;
          tail += 1;
        }
      }
    }
  }

  for (let index = 0; index < totalPixels; index += 1) {
    if (mask[index] === 0 && visited[index] === 0) {
      mask[index] = 1;
    }
  }
}

function findConnectedComponents(mask, width, height, minAreaPixels) {
  const labels = new Int32Array(mask.length);
  const queue = new Int32Array(mask.length);
  const components = [];
  let currentLabel = 0;

  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] === 0 || labels[index] !== 0) {
      continue;
    }

    currentLabel += 1;
    let head = 0;
    let tail = 0;
    labels[index] = currentLabel;
    queue[tail] = index;
    tail += 1;

    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;

    while (head < tail) {
      const current = queue[head];
      head += 1;

      const x = current % width;
      const y = (current - x) / width;

      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        const rowOffset = ny * width;
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const neighbor = rowOffset + nx;
          if (mask[neighbor] === 1 && labels[neighbor] === 0) {
            labels[neighbor] = currentLabel;
            queue[tail] = neighbor;
            tail += 1;
          }
        }
      }
    }

    if (area >= minAreaPixels) {
      components.push({
        label: currentLabel,
        area,
        minX,
        minY,
        maxX,
        maxY,
      });
    }
  }

  return { components, labels };
}

function remapComponentsToSource(components, detectScale) {
  const inverseScale = 1 / detectScale;

  return components.map((component) => {
    const minX = clamp(Math.floor(component.minX * inverseScale), 0, state.originalWidth - 1);
    const minY = clamp(Math.floor(component.minY * inverseScale), 0, state.originalHeight - 1);
    const maxX = clamp(
      Math.ceil((component.maxX + 1) * inverseScale) - 1,
      minX,
      state.originalWidth - 1,
    );
    const maxY = clamp(
      Math.ceil((component.maxY + 1) * inverseScale) - 1,
      minY,
      state.originalHeight - 1,
    );

    return {
      label: component.label,
      area: component.area,
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
  });
}

function sortComponentsTopLeft(components) {
  return [...components].sort((left, right) => {
    const yDifference = left.minY - right.minY;
    if (Math.abs(yDifference) > 20) {
      return yDifference;
    }
    return left.minX - right.minX;
  });
}

function handleCanvasClick(event) {
  if (!state.sourceCanvas || state.components.length === 0) {
    return;
  }

  const canvasRect = elements.imageCanvas.getBoundingClientRect();
  const canvasX = ((event.clientX - canvasRect.left) * elements.imageCanvas.width) / canvasRect.width;
  const canvasY = ((event.clientY - canvasRect.top) * elements.imageCanvas.height) / canvasRect.height;
  const originalX = Math.round(canvasX / state.displayScale);
  const originalY = Math.round(canvasY / state.displayScale);

  const component = findComponentAtPoint(originalX, originalY);
  if (!component) {
    setStatus("No detected photo near that click. Try adjusting threshold and detect again.");
    return;
  }

  if (state.selectedComponentIds.has(component.id)) {
    state.selectedComponentIds.delete(component.id);
  } else {
    state.selectedComponentIds.add(component.id);
  }

  renderCanvas();
  renderExtractList();
  updateButtonStates();
  setStatus(`Selected ${state.selectedComponentIds.size} photo(s).`);
}

function findComponentAtPoint(originalX, originalY) {
  if (
    state.labelMap &&
    state.detectWidth > 0 &&
    state.detectHeight > 0 &&
    state.componentByLabel.size > 0
  ) {
    const detectX = clamp(
      Math.floor(originalX * state.detectScale),
      0,
      state.detectWidth - 1,
    );
    const detectY = clamp(
      Math.floor(originalY * state.detectScale),
      0,
      state.detectHeight - 1,
    );

    const detectIndex = detectY * state.detectWidth + detectX;
    const label = state.labelMap[detectIndex];

    if (label > 0) {
      const labeledComponent = state.componentByLabel.get(label);
      if (labeledComponent) {
        return labeledComponent;
      }
    }
  }

  for (const component of state.components) {
    if (
      originalX >= component.minX &&
      originalX <= component.maxX &&
      originalY >= component.minY &&
      originalY <= component.maxY
    ) {
      return component;
    }
  }

  let nearest = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const component of state.components) {
    const dx =
      originalX < component.minX
        ? component.minX - originalX
        : originalX > component.maxX
          ? originalX - component.maxX
          : 0;
    const dy =
      originalY < component.minY
        ? component.minY - originalY
        : originalY > component.maxY
          ? originalY - component.maxY
          : 0;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = component;
    }
  }

  const toleranceInOriginalPixels = Math.max(20, Math.round(30 / state.displayScale));
  if (nearest && bestDistance <= toleranceInOriginalPixels * toleranceInOriginalPixels) {
    return nearest;
  }

  return null;
}

function handleResize() {
  if (!state.sourceCanvas) {
    return;
  }
  updateDisplayCanvasSize();
  renderCanvas();
}

function updateDisplayCanvasSize() {
  const parentWidth = elements.imageCanvas.parentElement.clientWidth;
  const usableWidth = Math.max(200, parentWidth - 2);
  const scale = Math.min(1, usableWidth / state.originalWidth);
  const displayWidth = Math.max(1, Math.round(state.originalWidth * scale));
  const displayHeight = Math.max(1, Math.round(state.originalHeight * scale));

  state.displayScale = scale;
  elements.imageCanvas.width = displayWidth;
  elements.imageCanvas.height = displayHeight;
}

function renderCanvas() {
  const context = elements.imageCanvas.getContext("2d");
  context.clearRect(0, 0, elements.imageCanvas.width, elements.imageCanvas.height);

  if (!state.sourceCanvas) {
    return;
  }

  context.drawImage(
    state.sourceCanvas,
    0,
    0,
    state.originalWidth,
    state.originalHeight,
    0,
    0,
    elements.imageCanvas.width,
    elements.imageCanvas.height,
  );

  context.font = "14px sans-serif";
  context.lineWidth = 2;

  for (const component of state.components) {
    const isSelected = state.selectedComponentIds.has(component.id);
    const x = Math.round(component.minX * state.displayScale);
    const y = Math.round(component.minY * state.displayScale);
    const width = Math.max(1, Math.round(component.width * state.displayScale));
    const height = Math.max(1, Math.round(component.height * state.displayScale));

    context.strokeStyle = isSelected ? "#1db954" : "#f2b803";
    context.strokeRect(x, y, width, height);

    const label = String(component.displayIndex);
    const labelWidth = context.measureText(label).width + 10;
    const labelHeight = 18;
    context.fillStyle = isSelected ? "rgba(29, 185, 84, 0.88)" : "rgba(242, 184, 3, 0.88)";
    context.fillRect(x, y, labelWidth, labelHeight);
    context.fillStyle = "#0d1e2d";
    context.fillText(label, x + 5, y + 13);
  }
}

function renderExtractList() {
  elements.extractList.innerHTML = "";

  if (state.selectedComponentIds.size === 0) {
    elements.selectionCount.textContent = "No photos selected yet.";
    return;
  }

  const selectedComponents = getSelectedComponentsSorted();
  elements.selectionCount.textContent = `${selectedComponents.length} selected photo(s).`;

  for (const component of selectedComponents) {
    const crop = getCropRectangle(component);

    const item = document.createElement("article");
    item.className = "extract-item";

    const title = document.createElement("h3");
    title.textContent = `Photo ${component.displayIndex}`;

    const meta = document.createElement("p");
    meta.className = "extract-meta";
    meta.textContent = `Crop size: ${crop.width} x ${crop.height}px`;

    const preview = buildPreviewCanvas(crop);
    preview.className = "extract-preview";

    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.textContent = "Download";
    downloadButton.addEventListener("click", () => {
      downloadComponent(component, component.displayIndex);
    });

    item.appendChild(title);
    item.appendChild(meta);
    item.appendChild(preview);
    item.appendChild(downloadButton);
    elements.extractList.appendChild(item);
  }
}

function buildPreviewCanvas(crop) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, PREVIEW_MAX_WIDTH / crop.width, PREVIEW_MAX_HEIGHT / crop.height);
  canvas.width = Math.max(1, Math.round(crop.width * scale));
  canvas.height = Math.max(1, Math.round(crop.height * scale));

  const context = canvas.getContext("2d");
  context.drawImage(
    state.sourceCanvas,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );

  return canvas;
}

function getCropRectangle(component) {
  const padding = Number.parseInt(elements.paddingInput.value, 10) || 0;
  const x = clamp(component.minX - padding, 0, state.originalWidth - 1);
  const y = clamp(component.minY - padding, 0, state.originalHeight - 1);
  const maxX = clamp(component.maxX + padding, x, state.originalWidth - 1);
  const maxY = clamp(component.maxY + padding, y, state.originalHeight - 1);

  return {
    x,
    y,
    width: maxX - x + 1,
    height: maxY - y + 1,
  };
}

function downloadSelected() {
  const selectedComponents = getSelectedComponentsSorted();
  if (selectedComponents.length === 0) {
    setStatus("No selected photos to download.");
    return;
  }

  queueDownloads(selectedComponents);
  setStatus(`Starting download for ${selectedComponents.length} selected photo(s).`);
}

function downloadAllDetected() {
  if (state.components.length === 0) {
    setStatus("No detected photos to download.");
    return;
  }

  queueDownloads([...state.components]);
  setStatus(`Starting download for ${state.components.length} detected photo(s).`);
}

function queueDownloads(components) {
  const sorted = [...components].sort((left, right) => left.displayIndex - right.displayIndex);
  sorted.forEach((component, index) => {
    window.setTimeout(() => {
      downloadComponent(component, index + 1);
    }, index * 120);
  });
}

function downloadComponent(component, sequenceNumber) {
  const crop = getCropRectangle(component);
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = crop.width;
  exportCanvas.height = crop.height;

  const context = exportCanvas.getContext("2d");
  context.drawImage(
    state.sourceCanvas,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    crop.width,
    crop.height,
  );

  exportCanvas.toBlob(
    (blob) => {
      if (!blob) {
        setStatus("Export failed for one photo.");
        return;
      }

      const baseName = sanitizeFileName(state.loadedFileName);
      const sequence = String(sequenceNumber).padStart(2, "0");
      const fileName = `${baseName}_photo_${sequence}.jpg`;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
    },
    "image/jpeg",
    0.95,
  );
}

function clearSelections() {
  state.selectedComponentIds.clear();
  renderCanvas();
  renderExtractList();
  updateButtonStates();
  setStatus("Selection cleared.");
}

function getSelectedComponentsSorted() {
  return state.components
    .filter((component) => state.selectedComponentIds.has(component.id))
    .sort((left, right) => left.displayIndex - right.displayIndex);
}

function clearDetectedRegions() {
  state.detectScale = 1;
  state.detectWidth = 0;
  state.detectHeight = 0;
  state.labelMap = null;
  state.components = [];
  state.componentByLabel = new Map();
  state.selectedComponentIds.clear();
  renderExtractList();
}

function updateButtonStates() {
  const hasImage = Boolean(state.sourceCanvas);
  const hasDetections = state.components.length > 0;
  const hasSelection = state.selectedComponentIds.size > 0;

  elements.detectButton.disabled = !hasImage;
  elements.downloadAllButton.disabled = !hasDetections;
  elements.downloadSelectedButton.disabled = !hasSelection;
  elements.clearSelectionButton.disabled = !hasSelection;
}

function setStatus(message) {
  elements.statusText.textContent = message;
}

function stripExtension(filename) {
  return filename.replace(/\.[^/.]+$/, "");
}

function sanitizeFileName(text) {
  const cleaned = text.replace(/[^a-z0-9\-_]+/gi, "_").replace(/^_+|_+$/g, "");
  return cleaned || "scan";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
