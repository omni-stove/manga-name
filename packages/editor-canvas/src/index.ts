export {
  detachBubblePatch,
  joinBubblesPatch,
  joinCandidates,
  removeLastTailPatch,
} from './bubble-ops'
export { type CopiedElement, copyElement, pastePatch } from './clipboard-ops'
export { isLocked, removePatch } from './edit-ops'
export { EditorCanvas } from './editor-canvas'
export {
  compactOrderOps,
  fitBubblesPatch,
  type SplitAxis,
  splitPanelPatch,
} from './panel-ops'
export { convertSketchPatch, type SketchConversion } from './sketch-ops'
export type {
  CanvasMenuRequest,
  CanvasViewport,
  EditorCanvasProps,
  FillTool,
  Layers,
  ScribbleTool,
  Selection,
  SketchTool,
  Tool,
} from './types'
