import React, { useEffect, useMemo, useRef, useState } from "react";
import scenezLogo from "./assets/scenez_logo.png";

type Edit = { offset: number; before: number; after: number };

const clampByte = (n: number) => Math.max(0, Math.min(255, n | 0));
const toHex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
const parseHexByte = (s: string) => {
  const clean = s.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{1,2}$/.test(clean)) return null;
  return parseInt(clean, 16);
};

// The file ends with two lines, lower (floor) then upper (wall), each one int32 per column.
const footerSizeFor = (columns: number) => columns * 2 * 4;

// Fit a horizon line to a new width. New columns repeat the last column's value.
const fitLineToWidth = (line: number[], columns: number) =>
  line.length === 0
    ? line
    : Array.from({ length: columns }, (_, i) => line[Math.min(i, line.length - 1)]);

const isAllZeros = (line: number[]) => line.every((val) => val === 0);

export default function App() {
  // --- Color palette for 16 unique byte values ---
  const colorPalette = [
    "#FF6B6B", // Red - 0x00
    "#8B6F47", // Brown - 0x01 (dirt)
    "#4CBB17", // Kelly Green - 0x02 (grass)
    "#FFA07A", // Light Salmon - 0x03
    "#98D8C8", // Mint - 0x04
    "#F7DC6F", // Yellow - 0x05
    "#BB8FCE", // Purple - 0x06
    "#E76F51", // Terracotta - 0x07
    "#808080", // Rock Gray - 0x08 (stone)
    "#F8B739", // Orange - 0x09
    "#8E7CC3", // Lavender - 0x0A
    "#E8C17C", // Sandy Yellow - 0x0B (sand)
    "#F4A582", // Peach - 0x0C
    "#A8DADC", // Powder Blue - 0x0D
    "#87CEEB", // Light Blue - 0x0E (sky)
    "#6BCF7F", // Lime Green - 0x0F
  ];

  // --- Material names ---
  const materialNames: Record<number, string> = {
    0x01: "dirt (like in the yard)",
    0x02: "grass (& snow)",
    0x03: "smooth indoor flooring (wood, tile)",
    0x05: "carpet",
    0x06: "fabric",
    0x08: "stone",
    0x0B: "sand/sandy dirt",
    0x0D: "indoor/outdoor backdrop (house, fence, wallpaper, etc)",
    0x0E: "sky",
  };

  const getMaterialName = (value: number) => {
    return materialNames[value] || "unknown material";
  };

  // --- Map format assumptions (tweak these) ---
  const [width, setWidth] = useState(128);
  const [height, setHeight] = useState(96);
  const headerSize = 12; // Always 12 bytes
  const footerSize = footerSizeFor(width);
  const bytesPerTile = 1;

  // --- Raw file bytes ---
  const [buffer, setBuffer] = useState<Uint8Array | null>(null);
  const [fileName, setFileName] = useState<string>("map.bin");

  // --- Selection ---
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = useState<'brush' | 'rectangle' | 'hand' | 'paintbrush' | 'eraser' | 'eyedropper'>('brush');
  const [isDrawing, setIsDrawing] = useState(false);
  const [rectStart, setRectStart] = useState<{ x: number; y: number } | null>(null);
  const [rectCurrent, setRectCurrent] = useState<{ x: number; y: number } | null>(null);
  const [draggedBoundary, setDraggedBoundary] = useState<{ type: 'lower' | 'upper'; index: number } | null>(null);
  const [activeBoundary, setActiveBoundary] = useState<'lower' | 'upper'>('lower');
  const [sceneType, setSceneType] = useState<'indoor' | 'outdoor'>('outdoor');
  const [makeIdentical, setMakeIdentical] = useState(false);
  
  // --- Material editing mode ---
  const [editMode, setEditMode] = useState<'basic' | 'advanced'>('basic');
  const [selectedMaterial, setSelectedMaterial] = useState<number>(0x01);

  // --- Undo/redo ---
  const [undoStack, setUndoStack] = useState<Edit[]>([]);
  const [redoStack, setRedoStack] = useState<Edit[]>([]);

  // --- Canvas ---
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tileSize, setTileSize] = useState(8);
  const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null);

  // --- Boundary data from footer ---
  const [lowerBoundary, setLowerBoundary] = useState<number[]>([]);
  const [upperBoundary, setUpperBoundary] = useState<number[]>([]);

  const tileCount = width * height;
  const requiredBytes = headerSize + tileCount * bytesPerTile + footerSize;

  const getOffset = (x: number, y: number) =>
    headerSize + (y * width + x) * bytesPerTile;

  const selectedTiles = useMemo(() => {
    return Array.from(sel).map(key => {
      const [x, y] = key.split(',').map(Number);
      return { x, y };
    });
  }, [sel]);

  const selectedOffsets = useMemo(() => {
    if (!buffer || sel.size === 0) return [];
    return selectedTiles.map(tile => {
      const off = getOffset(tile.x, tile.y);
      if (off < 0 || off >= buffer.length) return null;
      return off;
    }).filter((off): off is number => off !== null);
  }, [buffer, selectedTiles, headerSize, width]);

  const selectedOffset = selectedOffsets.length === 1 ? selectedOffsets[0] : null;

  const selectedValue = useMemo(() => {
    if (!buffer || selectedOffset == null) return null;
    return buffer[selectedOffset];
  }, [buffer, selectedOffset]);

  function applyEdit(offset: number, newValue: number, pushUndo = true) {
    if (!buffer) return;
    const before = buffer[offset];
    const after = clampByte(newValue);
    if (before === after) return;

    const next = new Uint8Array(buffer); // copy for immutability
    next[offset] = after;
    setBuffer(next);

    const edit: Edit = { offset, before, after };
    if (pushUndo) {
      setUndoStack((s) => [...s, edit]);
      setRedoStack([]); // clear redo on new action
    }
  }

  function applyEditToSelection(newValue: number) {
    if (!buffer || selectedOffsets.length === 0) return;
    
    const next = new Uint8Array(buffer);
    const edits: Edit[] = [];
    
    selectedOffsets.forEach(offset => {
      const before = buffer[offset];
      const after = clampByte(newValue);
      if (before !== after) {
        next[offset] = after;
        edits.push({ offset, before, after });
      }
    });
    
    if (edits.length > 0) {
      setBuffer(next);
      setUndoStack((s) => [...s, ...edits]);
      setRedoStack([]);
    }
  }

  function resizeMapData(newWidth: number, newHeight: number) {
    if (!buffer) return;
    
    const oldWidth = width;
    const oldHeight = height;
    const newTileCount = newWidth * newHeight;
    const oldTileCount = oldWidth * oldHeight;
    
    // Calculate new buffer size
    const newSize = headerSize + newTileCount * bytesPerTile + footerSizeFor(newWidth);
    const newBuffer = new Uint8Array(newSize);
    
    // Copy header
    for (let i = 0; i < headerSize; i++) {
      newBuffer[i] = buffer[i];
    }
    
    // Copy/resize map data
    if (newWidth === oldWidth) {
      // Same width, just height changed - simple copy/truncate
      const dataToCopy = Math.min(oldTileCount, newTileCount) * bytesPerTile;
      for (let i = 0; i < dataToCopy; i++) {
        newBuffer[headerSize + i] = buffer[headerSize + i];
      }
      // Fill new tiles with 0x02 if expanding
      for (let i = dataToCopy; i < newTileCount * bytesPerTile; i++) {
        newBuffer[headerSize + i] = 0x02;
      }
    } else {
      // Width changed - need to copy row by row
      const rowsToCopy = Math.min(oldHeight, newHeight);
      for (let y = 0; y < rowsToCopy; y++) {
        const colsToCopy = Math.min(oldWidth, newWidth);
        for (let x = 0; x < colsToCopy; x++) {
          const oldOffset = headerSize + (y * oldWidth + x) * bytesPerTile;
          const newOffset = headerSize + (y * newWidth + x) * bytesPerTile;
          newBuffer[newOffset] = buffer[oldOffset];
        }
        // Fill new columns with 0x02 if width increased
        for (let x = colsToCopy; x < newWidth; x++) {
          const newOffset = headerSize + (y * newWidth + x) * bytesPerTile;
          newBuffer[newOffset] = 0x02;
        }
      }
      // Fill new rows with 0x02 if height increased
      for (let y = rowsToCopy; y < newHeight; y++) {
        for (let x = 0; x < newWidth; x++) {
          const newOffset = headerSize + (y * newWidth + x) * bytesPerTile;
          newBuffer[newOffset] = 0x02;
        }
      }
    }
    
    // Carry both horizon lines along. Saving writes them into the footer.
    setLowerBoundary(fitLineToWidth(lowerBoundary, newWidth));
    setUpperBoundary(fitLineToWidth(upperBoundary, newWidth));
    
    setBuffer(newBuffer);
    setSel(new Set()); // Clear selection after resize
    // Undo steps hold byte offsets into the old layout, so they no longer apply
    setUndoStack([]);
    setRedoStack([]);
  }

  function updateWidth(newWidth: number) {
    setWidth(newWidth);
    if (buffer) {
      resizeMapData(newWidth, height);
    }
  }

  function updateHeight(newHeight: number) {
    setHeight(newHeight);
    if (buffer) {
      resizeMapData(width, newHeight);
    }
  }

  function undo() {
    if (!buffer) return;
    const last = undoStack[undoStack.length - 1];
    if (!last) return;

    const next = new Uint8Array(buffer);
    next[last.offset] = last.before;
    setBuffer(next);

    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, last]);
  }

  function redo() {
    if (!buffer) return;
    const last = redoStack[redoStack.length - 1];
    if (!last) return;

    const next = new Uint8Array(buffer);
    next[last.offset] = last.after;
    setBuffer(next);

    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, last]);
  }

  // File open/save
  async function onOpenFile(file: File) {
    const ab = await file.arrayBuffer();
    const bytes = new Uint8Array(ab);
    
    // Parse header (3 little-endian uint32s: tile size, height, width)
    if (bytes.length >= 12) {
      const view = new DataView(ab);
      const tileSizeFromFile = view.getUint32(0, true); // true = little endian
      const heightFromFile = view.getUint32(4, true);
      const widthFromFile = view.getUint32(8, true);
      
      // Update state with values from file
      setTileSize(tileSizeFromFile);
      setHeight(heightFromFile);
      setWidth(widthFromFile);
      
      // Parse footer boundary data
      const tileCount = widthFromFile * heightFromFile;
      const footerStart = headerSize + tileCount * bytesPerTile;
      const footerExpectedSize = footerSizeFor(widthFromFile);
      
      if (bytes.length >= footerStart + footerExpectedSize) {
        const lower: number[] = [];
        const upper: number[] = [];
        
        for (let i = 0; i < widthFromFile; i++) {
          // Read lower boundary (first array)
          const lowerOffset = footerStart + i * 4;
          lower.push(view.getUint32(lowerOffset, true));
          
          // Read upper boundary (second array)
          const upperOffset = footerStart + (widthFromFile + i) * 4;
          upper.push(view.getUint32(upperOffset, true));
        }
        
        setLowerBoundary(lower);
        setUpperBoundary(upper);
        
        // Check if upper boundary is all zeros (indicates indoor scene)
        const isIndoor = isAllZeros(upper);
        setSceneType(isIndoor ? 'indoor' : 'outdoor');
        if (isIndoor) setActiveBoundary('lower'); // the only line indoor scenes use
        
        // Check if both boundaries are identical (for outdoor scenes with makeIdentical)
        if (!isIndoor) {
          const areIdentical = lower.length === upper.length && lower.every((val, idx) => val === upper[idx]);
          setMakeIdentical(areIdentical);
        } else {
          setMakeIdentical(false);
        }
      } else {
        setLowerBoundary([]);
        setUpperBoundary([]);
      }
    }
    
    setBuffer(bytes);
    setFileName(file.name);
    setSel(new Set());
    setUndoStack([]);
    setRedoStack([]);
  }

  function onSaveFile() {
    if (!buffer) return;
    
    // Validate boundary data before saving
    const validationErrors: string[] = [];
    
    // The file must be exactly header + tiles + both horizon lines
    if (buffer.length !== requiredBytes) {
      validationErrors.push(`The file would be ${buffer.length} bytes, but a ${width}×${height} map must be exactly ${requiredBytes} bytes.`);
    }
    
    // Check that both boundaries have exactly width values
    if (lowerBoundary.length !== width) {
      validationErrors.push(`Lower boundary has ${lowerBoundary.length} values but should have ${width} values (one per column).`);
    }
    if (upperBoundary.length !== width) {
      validationErrors.push(`Upper boundary has ${upperBoundary.length} values but should have ${width} values (one per column).`);
    }
    
    // Check for missing values (all columns must have a value)
    for (let i = 0; i < width; i++) {
      if (i >= lowerBoundary.length || lowerBoundary[i] === undefined || lowerBoundary[i] < 0) {
        validationErrors.push(`Lower boundary is missing a value at column ${i}.`);
        break;
      }
      if (i >= upperBoundary.length || upperBoundary[i] === undefined || upperBoundary[i] < 0) {
        validationErrors.push(`Upper boundary is missing a value at column ${i}.`);
        break;
      }
    }
    
    if (validationErrors.length > 0) {
      alert('❌ Cannot save file - Validation Errors:\n\n' + validationErrors.join('\n\n') + '\n\nPlease ensure:\n- Each horizon has exactly ' + width + ' values\n- All columns have a boundary point\n- No column has multiple points');
      return;
    }
    
    // Create a copy of the buffer to write header values
    const output = new Uint8Array(buffer);
    const view = new DataView(output.buffer);
    
    // Write header values (3 little-endian uint32s: tile size, height, width)
    view.setUint32(0, tileSize, true); // true = little endian
    view.setUint32(4, height, true);
    view.setUint32(8, width, true);
    
    // Write boundary data to footer (the checks above guarantee that it fits)
    const footerStart = headerSize + tileCount * bytesPerTile;
    for (let i = 0; i < width; i++) {
      view.setUint32(footerStart + i * 4, lowerBoundary[i], true);
      view.setUint32(footerStart + (width + i) * 4, upperBoundary[i], true);
    }
    
    const blob = new Blob([output.buffer as ArrayBuffer], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName.replace(/\.[^.]+$/, "") + "_edited.srf";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function onLoadBackgroundImage(file: File) {
    // Create a new image element
    const img = new Image();
    const url = URL.createObjectURL(file);
    
    img.onload = () => {
      // Only set the image after it's fully loaded
      setBackgroundImage(img);
      // Revoke the URL after a short delay to ensure the image is rendered
      setTimeout(() => URL.revokeObjectURL(url), 100);
    };
    
    img.onerror = () => {
      alert('Failed to load background image');
      URL.revokeObjectURL(url);
    };
    
    // Start loading the image
    img.src = url;
  }

  function clearBackgroundImage() {
    setBackgroundImage(null);
  }

  // Canvas render
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    c.width = width * tileSize;
    c.height = height * tileSize;

    ctx.clearRect(0, 0, c.width, c.height);

    // Draw background image if loaded
    if (backgroundImage) {
      ctx.drawImage(backgroundImage, 0, 0, c.width, c.height);
    }

    // draw tiles with colors based on byte value (semi-transparent)
    // Use color palette based on byte value (up to 16 colors)
    const colorIndexAt = (x: number, y: number) => {
      const off = buffer ? getOffset(x, y) : null;
      const v = buffer && off != null && off < buffer.length ? buffer[off] : 0;
      return v % 16;
    };
    // Make tiles semi-transparent when background image is present
    const alpha = backgroundImage ? 0.6 : 1.0;
    const alphaHex = Math.round(alpha * 255).toString(16).padStart(2, '0');
    // Tiles of the same color side by side in a row are filled as one rectangle, which draws the
    // same pixels: tile by tile, a 240×180 map (43,200 tiles) made every brush stroke lag.
    for (let y = 0; y < height; y++) {
      let runStart = 0;
      for (let x = 1; x <= width; x++) {
        if (x < width && colorIndexAt(x, y) === colorIndexAt(runStart, y)) continue;
        ctx.fillStyle = colorPalette[colorIndexAt(runStart, y)] + alphaHex;
        ctx.fillRect(runStart * tileSize, y * tileSize, (x - runStart) * tileSize, tileSize);
        runStart = x;
      }
    }

    // grid lines: all the vertical lines as one path, then all the horizontal ones. The lines of
    // one path never overlap, so this draws what one stroke per line drew, much faster.
    ctx.strokeStyle = "rgba(0,0,0,0.2)";
    ctx.beginPath();
    for (let x = 0; x <= width; x++) {
      ctx.moveTo(x * tileSize + 0.5, 0);
      ctx.lineTo(x * tileSize + 0.5, height * tileSize);
    }
    ctx.stroke();
    ctx.beginPath();
    for (let y = 0; y <= height; y++) {
      ctx.moveTo(0, y * tileSize + 0.5);
      ctx.lineTo(width * tileSize, y * tileSize + 0.5);
    }
    ctx.stroke();

    // selection outline
    if (sel.size > 0) {
      ctx.strokeStyle = "rgba(255,0,0,0.9)";
      ctx.lineWidth = 2;
      selectedTiles.forEach(tile => {
        ctx.strokeRect(tile.x * tileSize + 1, tile.y * tileSize + 1, tileSize - 2, tileSize - 2);
      });
      ctx.lineWidth = 1;
    }

    // rectangle preview (during rectangle selection)
    if (selectionMode === 'rectangle' && rectStart && rectCurrent) {
      const x1 = Math.min(rectStart.x, rectCurrent.x);
      const y1 = Math.min(rectStart.y, rectCurrent.y);
      const x2 = Math.max(rectStart.x, rectCurrent.x);
      const y2 = Math.max(rectStart.y, rectCurrent.y);
      
      ctx.strokeStyle = "rgba(0,100,255,0.8)";
      ctx.fillStyle = "rgba(0,100,255,0.15)";
      ctx.lineWidth = 2;
      ctx.fillRect(x1 * tileSize, y1 * tileSize, (x2 - x1 + 1) * tileSize, (y2 - y1 + 1) * tileSize);
      ctx.strokeRect(x1 * tileSize, y1 * tileSize, (x2 - x1 + 1) * tileSize, (y2 - y1 + 1) * tileSize);
      ctx.lineWidth = 1;
    }

    // Draw boundary curves from footer data
    if (lowerBoundary.length > 0 && upperBoundary.length > 0) {
      // Determine color based on makeIdentical flag
      const lowerColor = makeIdentical ? "rgba(0,200,0,0.9)" : "rgba(255,0,0,0.9)";
      const upperColor = makeIdentical ? "rgba(0,200,0,0.9)" : "rgba(0,100,255,0.9)";
      
      // Draw lower boundary points (red dots, or green if identical)
      ctx.fillStyle = lowerColor;
      for (let i = 0; i < lowerBoundary.length && i < width; i++) {
        const x_pixel = i * tileSize;
        const y_pixel = lowerBoundary[i];
        // Skip erased points (negative values)
        if (y_pixel >= 0) {
          ctx.beginPath();
          ctx.arc(x_pixel, y_pixel, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      
      // Draw upper boundary points (blue dots, or green if identical) - only for outdoor scenes
      if (sceneType === 'outdoor') {
        ctx.fillStyle = upperColor;
        for (let i = 0; i < upperBoundary.length && i < width; i++) {
          const x_pixel = i * tileSize;
          const y_pixel = upperBoundary[i];
          // Skip erased points (negative values)
          if (y_pixel >= 0) {
            ctx.beginPath();
            ctx.arc(x_pixel, y_pixel, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  }, [buffer, width, height, headerSize, sel, selectedTiles, selectionMode, rectStart, rectCurrent, tileSize, backgroundImage, lowerBoundary, upperBoundary, sceneType, makeIdentical]);

  function addTileToSelection(x: number, y: number) {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const key = `${x},${y}`;
    setSel(prev => new Set(prev).add(key));
  }

  function onCanvasMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const x = Math.floor(mx / tileSize);
    const y = Math.floor(my / tileSize);
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    
    setIsDrawing(true);
    
    if (selectionMode === 'eyedropper') {
      // Eyedropper: pick material from clicked tile
      if (buffer) {
        const off = getOffset(x, y);
        if (off >= 0 && off < buffer.length) {
          const pickedValue = buffer[off];
          setSelectedMaterial(pickedValue);
          // Auto-switch to brush mode after picking
          setSelectionMode('brush');
        }
      }
      return;
    } else if (selectionMode === 'brush') {
      const key = `${x},${y}`;
      if (e.shiftKey) {
        // Add to selection
        setSel(prev => new Set(prev).add(key));
      } else {
        // Start new selection
        setSel(new Set([key]));
      }
      
      // In basic mode, immediately apply the selected material
      if (editMode === 'basic' && buffer) {
        const off = getOffset(x, y);
        if (off >= 0 && off < buffer.length) {
          applyEdit(off, selectedMaterial, true);
        }
      }
    } else if (selectionMode === 'rectangle') {
      // Start rectangle selection
      setRectStart({ x, y });
      setRectCurrent({ x, y });
      if (!e.shiftKey) {
        setSel(new Set());
      }
    } else if (selectionMode === 'hand') {
      // Check if clicking near a boundary point
      const clickThreshold = 10; // pixels
      
      // Check lower boundary
      if (x < lowerBoundary.length) {
        const lowerY = lowerBoundary[x];
        if (Math.abs(my - lowerY) < clickThreshold) {
          setDraggedBoundary({ type: 'lower', index: x });
          return;
        }
      }
      
      // Check upper boundary (only for outdoor scenes)
      if (sceneType === 'outdoor' && x < upperBoundary.length) {
        const upperY = upperBoundary[x];
        if (Math.abs(my - upperY) < clickThreshold) {
          setDraggedBoundary({ type: 'upper', index: x });
          return;
        }
      }
    } else if (selectionMode === 'paintbrush') {
      // Paint a boundary point at the clicked location
      const newY = Math.round(my / tileSize) * tileSize;
      if (activeBoundary === 'lower') {
        const newLower = [...lowerBoundary];
        while (newLower.length < width) newLower.push(0);
        newLower[x] = newY;
        setLowerBoundary(newLower);
        if (makeIdentical) {
          const newUpper = [...upperBoundary];
          while (newUpper.length < width) newUpper.push(0);
          newUpper[x] = newY;
          setUpperBoundary(newUpper);
        }
      } else {
        const newUpper = [...upperBoundary];
        while (newUpper.length < width) newUpper.push(0);
        newUpper[x] = newY;
        setUpperBoundary(newUpper);
        if (makeIdentical) {
          const newLower = [...lowerBoundary];
          while (newLower.length < width) newLower.push(0);
          newLower[x] = newY;
          setLowerBoundary(newLower);
        }
      }
    } else if (selectionMode === 'eraser') {
      // Erase by setting value to -1 (will be skipped during drawing)
      if (activeBoundary === 'lower') {
        const newLower = [...lowerBoundary];
        if (x < newLower.length) {
          newLower[x] = -1;
          setLowerBoundary(newLower);
        }
        if (makeIdentical) {
          const newUpper = [...upperBoundary];
          if (x < newUpper.length) {
            newUpper[x] = -1;
            setUpperBoundary(newUpper);
          }
        }
      } else {
        const newUpper = [...upperBoundary];
        if (x < newUpper.length) {
          newUpper[x] = -1;
          setUpperBoundary(newUpper);
        }
        if (makeIdentical) {
          const newLower = [...lowerBoundary];
          if (x < newLower.length) {
            newLower[x] = -1;
            setLowerBoundary(newLower);
          }
        }
      }
    }
  }

  function onCanvasMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!isDrawing) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const x = Math.floor(mx / tileSize);
    const y = Math.floor(my / tileSize);
    
    if (selectionMode === 'brush') {
      addTileToSelection(x, y);
      
      // In basic mode, paint as you drag
      if (editMode === 'basic' && buffer && x >= 0 && x < width && y >= 0 && y < height) {
        const off = getOffset(x, y);
        if (off >= 0 && off < buffer.length) {
          applyEdit(off, selectedMaterial, true);
        }
      }
    } else if (selectionMode === 'rectangle' && rectStart) {
      setRectCurrent({ x, y });
    } else if (selectionMode === 'hand' && draggedBoundary) {
      // Update the dragged boundary point
      const newY = Math.max(0, Math.min(height * tileSize - 1, Math.round(my / tileSize) * tileSize));
      
      if (draggedBoundary.type === 'lower') {
        const newLower = [...lowerBoundary];
        newLower[draggedBoundary.index] = newY;
        setLowerBoundary(newLower);
        if (makeIdentical) {
          const newUpper = [...upperBoundary];
          newUpper[draggedBoundary.index] = newY;
          setUpperBoundary(newUpper);
        }
      } else {
        const newUpper = [...upperBoundary];
        newUpper[draggedBoundary.index] = newY;
        setUpperBoundary(newUpper);
        if (makeIdentical) {
          const newLower = [...lowerBoundary];
          newLower[draggedBoundary.index] = newY;
          setLowerBoundary(newLower);
        }
      }
    } else if (selectionMode === 'paintbrush') {
      // Continue painting as mouse moves
      if (x >= 0 && x < width) {
        const newY = Math.round(my / tileSize) * tileSize;
        if (activeBoundary === 'lower') {
          const newLower = [...lowerBoundary];
          while (newLower.length < width) newLower.push(0);
          newLower[x] = newY;
          setLowerBoundary(newLower);
          if (makeIdentical) {
            const newUpper = [...upperBoundary];
            while (newUpper.length < width) newUpper.push(0);
            newUpper[x] = newY;
            setUpperBoundary(newUpper);
          }
        } else {
          const newUpper = [...upperBoundary];
          while (newUpper.length < width) newUpper.push(0);
          newUpper[x] = newY;
          setUpperBoundary(newUpper);
          if (makeIdentical) {
            const newLower = [...lowerBoundary];
            while (newLower.length < width) newLower.push(0);
            newLower[x] = newY;
            setLowerBoundary(newLower);
          }
        }
      }
    } else if (selectionMode === 'eraser' && isDrawing) {
      // Continue erasing as mouse moves
      if (x >= 0 && x < width) {
        if (activeBoundary === 'lower') {
          const newLower = [...lowerBoundary];
          if (x < newLower.length) {
            newLower[x] = -1;
            setLowerBoundary(newLower);
          }
          if (makeIdentical) {
            const newUpper = [...upperBoundary];
            if (x < newUpper.length) {
              newUpper[x] = -1;
              setUpperBoundary(newUpper);
            }
          }
        } else {
          const newUpper = [...upperBoundary];
          if (x < newUpper.length) {
            newUpper[x] = -1;
            setUpperBoundary(newUpper);
          }
          if (makeIdentical) {
            const newLower = [...lowerBoundary];
            if (x < newLower.length) {
              newLower[x] = -1;
              setLowerBoundary(newLower);
            }
          }
        }
      }
    }
  }

  function onCanvasMouseUp(e: React.MouseEvent<HTMLCanvasElement>) {
    if (selectionMode === 'rectangle' && rectStart && rectCurrent) {
      // Finalize rectangle selection
      const x1 = Math.min(rectStart.x, rectCurrent.x);
      const y1 = Math.min(rectStart.y, rectCurrent.y);
      const x2 = Math.max(rectStart.x, rectCurrent.x);
      const y2 = Math.max(rectStart.y, rectCurrent.y);
      
      const newTiles = new Set<string>();
      for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
          if (x >= 0 && x < width && y >= 0 && y < height) {
            newTiles.add(`${x},${y}`);
          }
        }
      }
      
      if (e.shiftKey) {
        // Add to existing selection
        setSel(prev => new Set([...prev, ...newTiles]));
      } else {
        // Replace selection
        setSel(newTiles);
      }
      
      // In basic mode, apply material to all selected tiles
      if (editMode === 'basic' && buffer) {
        const nextBuffer = new Uint8Array(buffer);
        let hasChanges = false;
        
        for (let y = y1; y <= y2; y++) {
          for (let x = x1; x <= x2; x++) {
            if (x >= 0 && x < width && y >= 0 && y < height) {
              const off = getOffset(x, y);
              if (off >= 0 && off < buffer.length) {
                const newValue = clampByte(selectedMaterial);
                if (nextBuffer[off] !== newValue) {
                  nextBuffer[off] = newValue;
                  hasChanges = true;
                }
              }
            }
          }
        }
        
        if (hasChanges) {
          setBuffer(nextBuffer);
          // Clear undo/redo for batch operations to keep it simple
          setUndoStack([]);
          setRedoStack([]);
        }
      }
      
      setRectStart(null);
      setRectCurrent(null);
    }
    setIsDrawing(false);
    setDraggedBoundary(null);
  }

  const okSize = buffer ? buffer.length === requiredBytes : true;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 400px", height: "100vh" }}>
      {/* Left panel - Canvas only */}
      {/* The canvas is centred by its auto margins, not by centring the panel: a map larger than
          the panel (240×180 is 1920×1440) would then overflow to the left and top as well, where
          it cannot be scrolled to. Auto margins centre a small map and become 0 for a large one. */}
      <div style={{ padding: 16, overflow: "auto", display: "flex" }}>
        <canvas
          ref={canvasRef}
          onMouseDown={onCanvasMouseDown}
          onMouseMove={onCanvasMouseMove}
          onMouseUp={onCanvasMouseUp}
          onMouseLeave={onCanvasMouseUp}
          style={{ margin: "auto", cursor: "crosshair", border: "1px solid rgba(0,0,0,0.2)", borderRadius: 8 }}
        />
      </div>

      {/* Right panel - All controls */}
      <div style={{ padding: 16, borderLeft: "1px solid rgba(0,0,0,0.1)", overflow: "auto" }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 16 }}>
          <img src={scenezLogo} alt="Scenez Logo" style={{ maxWidth: "100%", height: "auto" }} />
        </div>
        
        {!buffer && (
          <div style={{ opacity: 0.7, marginBottom: 16, padding: 8, background: "rgba(0,0,0,0.03)", borderRadius: 6 }}>
            Load a file to start editing.
          </div>
        )}
        
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
          <label style={{ cursor: "pointer", padding: "6px 12px", background: "rgba(100,150,255,0.1)", borderRadius: 6, border: "1px solid rgba(100,150,255,0.3)" }}>
            <input
              type="file"
              accept=".srf"
              onChange={(e) => e.target.files?.[0] && onOpenFile(e.target.files[0])}
              style={{ display: "none" }}
            />
            📁 Load .srf File
          </label>
          <button onClick={onSaveFile} disabled={!buffer}>Save</button>
          <button onClick={undo} disabled={undoStack.length === 0}>Undo</button>
          <button onClick={redo} disabled={redoStack.length === 0}>Redo</button>
        </div>
        
        <div style={{ display: "flex", gap: 12, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ cursor: "pointer", padding: "6px 12px", background: "rgba(100,150,255,0.1)", borderRadius: 6, border: "1px solid rgba(100,150,255,0.3)" }}>
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.bmp"
              onChange={(e) => e.target.files?.[0] && onLoadBackgroundImage(e.target.files[0])}
              style={{ display: "none" }}
            />
            📷 Load Background Image
          </label>
          {backgroundImage && (
            <button onClick={clearBackgroundImage}>Clear Background</button>
          )}
          {backgroundImage && (
            <span style={{ fontSize: 12, opacity: 0.7 }}>✓ Background loaded</span>
          )}
        </div>
        
        {buffer && (
          <div style={{ marginBottom: 12, padding: 8, background: "rgba(0,0,0,0.03)", borderRadius: 6, fontSize: 12 }}>
            <div><b>File:</b> {fileName}</div>
            <div><b>Size:</b> {buffer.length} bytes</div>
            <div><b>Format:</b> {width}×{height}, {tileSize}px tiles</div>
          </div>
        )}

        {/* Scene Materials Section */}
        <div style={{ marginBottom: 16, padding: 12, border: "2px solid rgba(100,150,200,0.3)", borderRadius: 8, background: "rgba(100,150,200,0.05)" }}>
          <h3 style={{ margin: "0 0 12px 0", fontSize: 14, fontWeight: 600, color: "rgba(0,0,0,0.7)" }}>Scene Materials</h3>
          
          {/* Mode Selector */}
          <div style={{ marginBottom: 12, padding: 8, background: "rgba(255,255,255,0.5)", borderRadius: 6 }}>
            <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 600 }}>Edit Mode:</div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="radio"
                  checked={editMode === 'basic'}
                  onChange={() => setEditMode('basic')}
                />
                <span>Basic</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="radio"
                  checked={editMode === 'advanced'}
                  onChange={() => setEditMode('advanced')}
                />
                <span>Advanced</span>
              </label>
            </div>
          </div>
          
          {/* Basic Mode Tools */}
          {editMode === 'basic' && (
            <div style={{ marginBottom: 12, padding: 8, background: "rgba(200,255,200,0.2)", borderRadius: 6 }}>
              <div style={{ marginBottom: 8, fontSize: 12, fontWeight: 600 }}>Material Selection:</div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="radio"
                    checked={selectionMode === 'eyedropper'}
                    onChange={() => setSelectionMode('eyedropper')}
                  />
                  <span>💧 Eyedropper</span>
                </label>
                <label style={{ fontSize: 12, display: "block", marginTop: 8, width: "100%" }}>
                  or Dropdown:{" "}
                  <select 
                    value={selectedMaterial} 
                    onChange={(e) => setSelectedMaterial(Number(e.target.value))}
                    style={{ padding: "2px 4px", width: "100%", maxWidth: "100%", display: "block", marginTop: 4, boxSizing: "border-box" }}
                  >
                    <option value={0x01}>0x01 - dirt (like in the yard)</option>
                    <option value={0x02}>0x02 - grass (& snow)</option>
                    <option value={0x03}>0x03 - smooth indoor flooring (wood, tile)</option>
                    <option value={0x05}>0x05 - carpet</option>
                    <option value={0x06}>0x06 - fabric</option>
                    <option value={0x08}>0x08 - stone</option>
                    <option value={0x0B}>0x0B - sand/sandy dirt</option>
                    <option value={0x0D}>0x0D - indoor/outdoor backdrop (house, fence, wallpaper, etc)</option>
                    <option value={0x0E}>0x0E - sky</option>
                  </select>
                </label>
                <div style={{ padding: "4px 8px", background: colorPalette[selectedMaterial % 16], borderRadius: 4, fontSize: 11, fontWeight: 600, color: "white", textShadow: "0 0 2px black" }}>
                  Selected: 0x{selectedMaterial.toString(16).toUpperCase().padStart(2, '0')} - {getMaterialName(selectedMaterial)}
                </div>
              </div>
            </div>
          )}
          
          {/* Tool Selector */}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="radio"
                checked={selectionMode === 'brush'}
                onChange={() => setSelectionMode('brush')}
              />
              <span>🖌️ Brush Mode</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="radio"
                checked={selectionMode === 'rectangle'}
                onChange={() => setSelectionMode('rectangle')}
              />
              <span>⬜ Rectangle Mode</span>
            </label>
          </div>
        </div>

        {/* Horizon Editor Section */}
        <div style={{ marginBottom: 16, padding: 12, border: "2px solid rgba(150,100,200,0.3)", borderRadius: 8, background: "rgba(150,100,200,0.05)" }}>
          <h3 style={{ margin: "0 0 12px 0", fontSize: 14, fontWeight: 600, color: "rgba(0,0,0,0.7)" }}>Horizon Editor</h3>
          
          {/* Scene Type Selector */}
          <div style={{ marginBottom: 12, padding: 8, background: "rgba(255,255,255,0.5)", borderRadius: 6 }}>
            <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 600 }}>Scene Type:</div>
            <div style={{ display: "flex", gap: 12, marginBottom: 8 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="radio"
                  checked={sceneType === 'indoor'}
                  onChange={() => {
                    setSceneType('indoor');
                    setUpperBoundary(new Array(width).fill(0));
                    setActiveBoundary('lower'); // the only line indoor scenes use
                    setMakeIdentical(false);
                  }}
                />
                <span>Is Indoors</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="radio"
                  checked={sceneType === 'outdoor'}
                  onChange={() => setSceneType('outdoor')}
                />
                <span>Is Outdoors</span>
              </label>
            </div>
            <div style={{ fontSize: 10, opacity: 0.7, lineHeight: 1.4 }}>
              <strong>Note:</strong> Indoor areas only use the lower (red) horizon, where the floor meets the wall. The upper (blue) horizon is used in outdoor scenes to delineate between the fence/background and the sky.
            </div>
          </div>
          
          {/* Active Boundary Selector (only for outdoor) */}
          {sceneType === 'outdoor' && (
            <div style={{ marginBottom: 12, padding: 8, background: "rgba(255,255,255,0.5)", borderRadius: 6 }}>
              <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 600 }}>Active Horizon:</div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="radio"
                    checked={activeBoundary === 'lower'}
                    onChange={() => setActiveBoundary('lower')}
                  />
                  <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 16, height: 16, background: makeIdentical ? "green" : "red", borderRadius: "50%", display: "inline-block" }}></span>
                    Lower
                  </span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="radio"
                    checked={activeBoundary === 'upper'}
                    onChange={() => setActiveBoundary('upper')}
                  />
                  <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 16, height: 16, background: makeIdentical ? "green" : "blue", borderRadius: "50%", display: "inline-block" }}></span>
                    Upper
                  </span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", marginLeft: 12 }}>
                  <input
                    type="checkbox"
                    checked={makeIdentical}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setMakeIdentical(checked);
                      if (checked) {
                        // Sync lower to upper, unless upper was zeroed by "Is Indoors"
                        if (isAllZeros(upperBoundary)) {
                          setUpperBoundary([...lowerBoundary]);
                        } else {
                          setLowerBoundary([...upperBoundary]);
                        }
                      }
                    }}
                  />
                  <span style={{ fontSize: 11 }}>Make Identical</span>
                </label>
              </div>
            </div>
          )}
          
          {/* Tool Selector */}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="radio"
                checked={selectionMode === 'hand'}
                onChange={() => setSelectionMode('hand')}
              />
              <span>✋ Hand Tool</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="radio"
                checked={selectionMode === 'paintbrush'}
                onChange={() => setSelectionMode('paintbrush')}
              />
              <span>🖌️ Paintbrush</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="radio"
                checked={selectionMode === 'eraser'}
                onChange={() => setSelectionMode('eraser')}
              />
              <span>🧹 Eraser</span>
            </label>
          </div>
          
          <div style={{ fontSize: 11, opacity: 0.7, lineHeight: 1.4 }}>
            <strong>Hand:</strong> Drag individual points. <strong>Paintbrush:</strong> Click or drag to draw. <strong>Eraser:</strong> Click or drag to remove a point.
          </div>
        </div>

        {/* HIGHLY EXPERIMENTAL Section */}
        <div style={{ marginBottom: 16, padding: 12, border: "2px solid rgba(255,150,0,0.3)", borderRadius: 8, background: "rgba(255,150,0,0.05)" }}>
          <h3 style={{ margin: "0 0 12px 0", fontSize: 14, fontWeight: 600, color: "rgba(200,100,0,0.9)" }}>⚠️ HIGHLY EXPERIMENTAL <span style={{ fontSize: 11, fontWeight: 400, opacity: 0.8 }}>(for use with expanded size playscenes only)</span></h3>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label>
              Width{" "}
              <SizeInput value={width} onCommit={updateWidth} />
            </label>
            <label>
              Height{" "}
              <SizeInput value={height} onCommit={updateHeight} />
            </label>
            <label>
              Tile Size{" "}
              <input
                type="number"
                value={tileSize}
                onChange={(e) => setTileSize(Math.max(1, Number(e.target.value)))}
                style={{ width: 80 }}
              />
            </label>
          </div>
          <div style={{ fontSize: 11, opacity: 0.7, lineHeight: 1.4, marginTop: 8 }}>
            Width and height change when you press Enter or leave the box. New columns repeat the last point of each horizon.
          </div>
        </div>

        <div style={{ display: "flex", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
          {!okSize && (
            <span style={{ color: "crimson" }}>
              This file is {buffer?.length} bytes, but a {width}×{height} map must be exactly {requiredBytes} bytes (header, tiles and both horizons). It cannot be saved like this.
            </span>
          )}
        </div>

        {buffer && (
          <>
            <h3 style={{ marginTop: 16, marginBottom: 8 }}>Material Editor</h3>            <div style={{ padding: 12, border: "1px solid rgba(0,0,0,0.12)", borderRadius: 10 }}>
              <div style={{ marginBottom: 8 }}>
                <b>Selection:</b>{" "}
                {sel.size === 0 ? "none" : `${sel.size} tile${sel.size > 1 ? 's' : ''}`}
              </div>

              {sel.size > 0 && (
                <>
                  <div style={{ marginBottom: 8, fontSize: 12, opacity: 0.7 }}>
                    {editMode === 'basic' 
                      ? `Basic Mode: ${selectionMode === 'eyedropper' ? 'Click a tile to pick its material.' : 'Painting with material 0x' + selectedMaterial.toString(16).toUpperCase().padStart(2, '0')}`
                      : selectionMode === 'brush' 
                        ? 'Brush Mode: Click and drag to paint. Hold Shift to add tiles.'
                        : 'Rectangle Mode: Click and drag to select a rectangle. Hold Shift to add to selection.'}
                  </div>
                  <button 
                    onClick={() => setSel(new Set())} 
                    style={{ marginBottom: 12 }}
                  >
                    Clear Selection
                  </button>
                </>
              )}

              {editMode === 'advanced' && sel.size === 1 && selectedOffset != null && selectedValue != null && (
                <>
                  <div style={{ marginBottom: 12, padding: "8px", background: "rgba(255,165,0,0.15)", borderRadius: 6, border: "1px solid rgba(255,165,0,0.3)", fontSize: 11 }}>
                    ⚠️ <strong>Warning:</strong> The results of selecting unknown material hex codes are unknown and may crash the game.
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <b>Offset:</b> 0x{selectedOffset.toString(16).toUpperCase()}
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <b>Value:</b> 0x{toHex2(selectedValue)} ({selectedValue})
                  </div>

                  <HexInput
                    value={toHex2(selectedValue)}
                    onChangeHex={(hex) => {
                      const v = parseHexByte(hex);
                      if (v == null) return;
                      applyEdit(selectedOffset, v, true);
                    }}
                  />

                  <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={() => applyEdit(selectedOffset, selectedValue + 1)}>+1</button>
                    <button onClick={() => applyEdit(selectedOffset, selectedValue - 1)}>-1</button>
                    <button onClick={() => applyEdit(selectedOffset, 0x00)}>00</button>
                    <button onClick={() => applyEdit(selectedOffset, 0xFF)}>FF</button>
                  </div>
                </>
              )}

              {editMode === 'advanced' && sel.size > 1 && (
                <>
                  <div style={{ marginBottom: 12, padding: "8px", background: "rgba(255,165,0,0.15)", borderRadius: 6, border: "1px solid rgba(255,165,0,0.3)", fontSize: 11 }}>
                    ⚠️ <strong>Warning:</strong> The results of selecting unknown material hex codes are unknown and may crash the game.
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <b>Bulk Edit ({sel.size} tiles):</b>
                  </div>
                  <HexInput
                    value=""
                    onChangeHex={(hex) => {
                      const v = parseHexByte(hex);
                      if (v == null) return;
                      applyEditToSelection(v);
                    }}
                  />
                  <div style={{ marginTop: 10, fontSize: 12, opacity: 0.7 }}>
                    Enter a hex value to apply to all selected tiles.
                  </div>
                </>
              )}

              {sel.size > 0 && selectedOffsets.length === 0 && (
                <div style={{ color: "crimson" }}>Selection is out of bounds for this file.</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Applies the number on Enter or on leaving the box, not per keystroke: typing "240"
// would otherwise crop the map to 2 columns, then 24, on the way there.
function SizeInput(props: { value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // null = not being edited

  function commit() {
    if (draft === null) return;
    setDraft(null);
    const value = Math.floor(Number(draft));
    if (value >= 1 && value !== props.value) props.onCommit(value);
  }

  return (
    <input
      type="number"
      min={1}
      value={draft ?? props.value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      style={{ width: 80 }}
    />
  );
}

function HexInput(props: { value: string; onChangeHex: (hex: string) => void }) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);

  return (
    <label style={{ display: "block" }}>
      <b>Edit hex (00–FF):</b>
      <input
        value={draft}
        onChange={(e) => {
          const v = e.target.value.toUpperCase().replace(/[^0-9A-F]/g, "");
          setDraft(v.slice(0, 2));
        }}
        onBlur={() => props.onChangeHex(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            props.onChangeHex(draft);
            (e.target as HTMLInputElement).blur();
          }
        }}
        style={{
          display: "block",
          marginTop: 6,
          fontSize: 16,
          padding: "8px 10px",
          width: 120,
          borderRadius: 8,
          border: "1px solid rgba(0,0,0,0.2)",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        }}
      />
      <div style={{ opacity: 0.7, marginTop: 6, fontSize: 12 }}>
        Tip: type “A” → becomes “0A” once you hit Enter/blur (you can implement that if you want).
      </div>
    </label>
  );
}
