/**
 * Justified row layout.
 *
 * Pure geometry: given aspect ratios, produce rows whose widths fill the
 * container. Every tile therefore has its final height before any image loads,
 * which is what stops the album from reflowing under the reader's thumb on a
 * slow connection.
 */

export interface LayoutItem<T> {
  photo: T
  width: number
}

export interface LayoutRow<T> {
  items: Array<LayoutItem<T>>
  height: number
}

export interface JustifyOptions {
  targetHeight?: number
  gap?: number
  containerWidth?: number
  /** floor/ceiling for a row's height, in px */
  minHeight?: number
  maxHeightFactor?: number
}

export function justify<T extends { ratio: number }>(
  photos: T[],
  {
    targetHeight = 260,
    gap = 6,
    containerWidth = 1140,
    minHeight = 120,
    maxHeightFactor = 2,
  }: JustifyOptions = {},
): Array<LayoutRow<T>> {
  const rows: Array<LayoutRow<T>> = []
  let current: T[] = []
  let ratioSum = 0

  const flush = (isLast: boolean) => {
    if (!current.length) return
    const available = containerWidth - gap * (current.length - 1)
    let height = available / ratioSum

    // A partial last row must not be stretched flush — that is what makes the
    // end of an album look "ragged" with one huge photo.
    if (isLast) height = Math.min(height, targetHeight * 1.35)
    height = Math.max(minHeight, Math.min(height, targetHeight * maxHeightFactor))

    rows.push({
      items: current.map((photo) => ({ photo, width: Math.max(24, Math.floor(photo.ratio * height)) })),
      height: Math.round(height),
    })
    current = []
    ratioSum = 0
  }

  for (const photo of photos) {
    current.push(photo)
    ratioSum += photo.ratio
    const projected = (containerWidth - gap * (current.length - 1)) / ratioSum
    if (projected <= targetHeight) flush(false)
  }
  flush(true)
  return rows
}
