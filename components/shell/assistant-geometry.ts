/** The widths of the split view. The frame and the code that opens a page beside the chat share them. */
export const ASSISTANT_PAGE_MIN_PX = 280;
export const ASSISTANT_CHAT_MIN_PX = 360;
export const ASSISTANT_SEAM_PX = 6;
/** Below this width a split cannot honor both minimums, so it paints full. */
export const ASSISTANT_SPLIT_MIN_WIDTH_PX = ASSISTANT_PAGE_MIN_PX + ASSISTANT_SEAM_PX + ASSISTANT_CHAT_MIN_PX;
