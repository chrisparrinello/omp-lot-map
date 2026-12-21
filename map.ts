// What the map knows, by where it lives. This file only hands it on.
//   setup.ts     the stations and the person's options
//   palette.ts   the colors
//   classify.ts  which station an action belongs to and what to call it (rewritten for omp)
//   shell.ts     the same for a shell line
//   label.ts     the small tools a label is made with
//   draw.ts      the drawing
//   feed.ts      the rows under it
//   cost.ts      the sums of `contextCost`
// Nothing here touches the engine.
export { STATIONS, setupFrom } from './setup.ts'
export type { Setup } from './setup.ts'
export { COLOR_NAMES } from './palette.ts'
export { classify, clean, firstLine, formatMs, formatTokens, memoryIds, servers, shortModel } from './classify.ts'
export type { Classified } from './classify.ts'
export { MAP_ASPECT, TRAIL_FADE_MS, TRAIL_HOLD_MS, drawMap, escapeXml, routeOf } from './draw.ts'
export { LIST_ROWS, describeNow, foldRows, keepNewest, nowParts } from './feed.ts'
export type { Row } from './feed.ts'
