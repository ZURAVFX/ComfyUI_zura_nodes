// Keep source-preserving work at or above the artist's captured raster. Model
// grids may move outwards, but this helper never silently downscales an
// otherwise supported source. Decoded results are restored by the caller.
export const SOURCE_MODEL_LIMITS = Object.freeze({
  minDimension: 256,
  maxDimension: 8192,
  maxPixels: 8_388_608,
  editAreaMaxPixels: 16 * 1024 * 1024,
});

const positiveInteger = (value, name) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${name} must be a positive whole number.`);
  return number;
};

export function ceilToGrid(value, quantum) {
  const size = positiveInteger(value, 'Image dimension');
  const step = positiveInteger(quantum, 'Resolution step');
  return Math.ceil(size / step) * step;
}

/**
 * Fit the source ratio near the requested area in model-grid pixels. Consider
 * a modest area band so the best ratio cannot win by shrinking the shot.
 * Only the two nearest short-axis grid points per long-axis size can win.
 */
export function fitRatioRaster(ratio, pixels, {step, min, maxWidth, maxHeight, maxPixels, ceiling = false}) {
  if (!(Number.isFinite(ratio) && ratio > 0 && Number.isFinite(pixels) && pixels > 0)) {
    throw new Error('Choose a valid image size.');
  }
  const grid = positiveInteger(step, 'Resolution step');
  const minimum = Math.ceil(positiveInteger(min, 'Minimum dimension') / grid);
  const portrait = ratio < 1;
  const aspect = portrait ? 1 / ratio : ratio;
  const longMax = Math.floor((portrait ? maxHeight : maxWidth) / grid);
  const shortMax = Math.floor((portrait ? maxWidth : maxHeight) / grid);
  const budget = Math.floor(maxPixels / (grid * grid));
  if (![longMax, shortMax].every(Number.isSafeInteger) || Math.min(longMax, shortMax) < minimum || !(budget >= minimum ** 2)) {
    throw new Error('The selected size is smaller than the model grid.');
  }
  // Stop growing when a side limit is reached. Chasing a larger pixel count
  // beyond that point would make a wide shot squarer (or a tall shot wider).
  const feasibleAspect = Math.min(aspect, longMax / minimum);
  const target = Math.max(minimum ** 2, Math.min(pixels / (grid * grid), budget,
    longMax ** 2 / feasibleAspect, shortMax ** 2 * feasibleAspect));
  // A single step on a small or coarse-grid canvas costs more pixels. Give
  // those canvases room to keep their shape; fine grids stay near the target.
  const tolerance = Math.max(0.03, Math.min(0.16, 1.25 / Math.sqrt(target / feasibleAspect)));
  const lowArea = target * (ceiling ? 0.8 : 1 - tolerance);
  const highArea = Math.min(budget, target * (ceiling ? 1 : 1 + tolerance));
  let best = null;
  for (let long = minimum; long <= Math.min(longMax, Math.floor(budget / minimum)); long++) {
    const maxShort = Math.min(shortMax, long, Math.floor(budget / long));
    const low = Math.max(minimum, Math.ceil(lowArea / long));
    const high = Math.min(maxShort, Math.floor(highArea / long));
    const ideal = low <= high ? Math.max(low, Math.min(high, long / aspect))
      : Math.max(minimum, Math.min(maxShort, target / long));
    for (let short = Math.floor(ideal); short <= Math.ceil(ideal); short++) {
      const area = long * short;
      const outside = Math.max(0, lowArea - area, area - highArea);
      const error = Math.abs(Math.log((long / short) / aspect));
      const distance = Math.abs(area - target);
      if (!best || outside < best.outside || outside === best.outside &&
          (error < best.error - 1e-12 || Math.abs(error - best.error) <= 1e-12 && distance < best.distance)) {
        best = {long, short, outside, error, distance};
      }
    }
  }
  return {
    width: (portrait ? best.short : best.long) * grid,
    height: (portrait ? best.long : best.short) * grid,
  };
}

const ceilScaledToGrid = (value, scaleNumerator, scaleDenominator, quantum) => {
  const top = BigInt(value) * BigInt(scaleNumerator);
  const bottom = BigInt(scaleDenominator) * BigInt(quantum);
  return Number((top + bottom - 1n) / bottom) * quantum;
};

/**
 * Scale just enough for the requested minimum axis, then move both axes up to
 * the model grid. Using one shared scale preserves the source aspect instead of
 * independently stretching a short axis to the minimum.
 */
export function sourceAlignedRaster(sourceWidth, sourceHeight, {minDimension = 256, quantum = 16} = {}) {
  const width = positiveInteger(sourceWidth, 'Source width');
  const height = positiveInteger(sourceHeight, 'Source height');
  const minimum = positiveInteger(minDimension, 'Minimum dimension');
  const step = positiveInteger(quantum, 'Resolution step');
  const alignedMinimum = ceilToGrid(minimum, step);
  const shortSide = Math.min(width, height);
  if (shortSide >= alignedMinimum) {
    return { width: ceilToGrid(width, step), height: ceilToGrid(height, step) };
  }

  if (width <= height) {
    return {
      width: alignedMinimum,
      height: ceilScaledToGrid(height, alignedMinimum, width, step),
    };
  }
  return {
    width: ceilScaledToGrid(width, alignedMinimum, height, step),
    height: alignedMinimum,
  };
}

/**
 * Resolve captured source pixels into a supported processing raster.
 * Explicit operational limits are reported as Studio limits, not model claims.
 */
export function sourceModelRaster(
  source,
  {
    quantum = 16,
    minDimension = SOURCE_MODEL_LIMITS.minDimension,
    maxDimension = SOURCE_MODEL_LIMITS.maxDimension,
    maxPixels = SOURCE_MODEL_LIMITS.maxPixels,
    label = 'This image model',
  } = {},
) {
  const sourceWidth = positiveInteger(source?.width, 'Source width');
  const sourceHeight = positiveInteger(source?.height, 'Source height');
  const step = positiveInteger(quantum, 'Resolution step');
  const minimum = positiveInteger(minDimension, 'Minimum dimension');
  const maximum = positiveInteger(maxDimension, 'Maximum dimension');
  const pixelLimit = positiveInteger(maxPixels, 'Pixel limit');

  if (sourceWidth > maximum || sourceHeight > maximum || sourceWidth * sourceHeight > pixelLimit) {
    throw new Error(
      `${label} cannot process ${sourceWidth} × ${sourceHeight} within Studio's ` +
      `${maximum}-pixel side and ${(pixelLimit / 1024 / 1024).toFixed(2)} MP operational canvas ` +
      'without reducing the source. Choose a compatible model or prepare a smaller delivery.',
    );
  }

  const { width, height } = sourceAlignedRaster(sourceWidth, sourceHeight, {
    minDimension: minimum,
    quantum: step,
  });
  if (width > maximum || height > maximum || width * height > pixelLimit) {
    throw new Error(
      `${label} cannot align ${sourceWidth} × ${sourceHeight} to its ${step}-pixel grid ` +
      `within Studio's ${(pixelLimit / 1024 / 1024).toFixed(2)} MP operational canvas ` +
      'without reducing the source. Choose a compatible model.',
    );
  }

  return {
    width,
    height,
    sourceWidth,
    sourceHeight,
    exact: width === sourceWidth && height === sourceHeight,
    scaleX: width / sourceWidth,
    scaleY: height / sourceHeight,
  };
}

export function modelRasterOptions(recipe = {}, {editArea = false} = {}) {
  const quantum = recipe.sizeStep ?? 16;
  const minDimension = recipe.minDimension ?? SOURCE_MODEL_LIMITS.minDimension;
  const maxDimension = recipe.maxDimension ?? SOURCE_MODEL_LIMITS.maxDimension;
  const maxPixels = editArea
    ? recipe.editAreaMaxPixels ?? SOURCE_MODEL_LIMITS.editAreaMaxPixels
    : recipe.maxPixels ?? SOURCE_MODEL_LIMITS.maxPixels;
  return {
    quantum,
    minDimension,
    maxDimension,
    maxPixels,
    // The shared resolution controls already use these short names.
    step: quantum,
    min: minDimension,
    max: maxDimension,
    label: recipe.name || 'This image model',
  };
}

export function editSourceRaster(references, recipe = {}, {editArea = false} = {}) {
  const source = references?.[0];
  if (!Number.isSafeInteger(Number(source?.width)) || !Number.isSafeInteger(Number(source?.height))) {
    throw new Error('Image 1 dimensions are missing. Re-upload it so Studio can read its actual size.');
  }
  return sourceModelRaster(source, modelRasterOptions(recipe, {editArea}));
}

export function restoreSourceSize(width, height) {
  return {
    width: positiveInteger(width, 'Source width'),
    height: positiveInteger(height, 'Source height'),
    crop: 'disabled',
  };
}
