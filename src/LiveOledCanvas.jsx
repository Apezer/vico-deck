import { useEffect, useMemo, useRef } from "react";
import {
  OLED_HEIGHT,
  OLED_WIDTH,
  ssd1306PageBufferToBitmap
} from "./oled-bitmap.js";
import { OLED_PIXEL_SCALE, drawPixelFrame } from "./oled-canvas-renderer.js";

export function OledFrameCanvas({ bitmap, label }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    drawPixelFrame(canvasRef.current, bitmap, 100);
  }, [bitmap]);

  return <canvas
    ref={canvasRef}
    width={OLED_WIDTH * OLED_PIXEL_SCALE}
    height={OLED_HEIGHT * OLED_PIXEL_SCALE}
    aria-label={label}
  />;
}

/** 仅 USB 提供 SSD1306 实时帧；其余情况与顶部示意图共用品牌预览。 */
export default function LiveOledCanvas({ frame, brandBitmap }) {
  const live = Boolean(frame?.bytes);
  const bitmap = useMemo(
    () => frame?.bytes ? ssd1306PageBufferToBitmap(frame.bytes) : brandBitmap,
    [frame, brandBitmap]
  );
  return <div className={`live-oled ${live ? "is-live" : "is-simulated"}`}>
    <div className="live-oled-meta">
      <span>{live ? "LIVE · DEVICE FRAME" : "PREVIEW · VICO"}</span>
      {live && <small>FRAME {frame.sequence}</small>}
    </div>
    <OledFrameCanvas bitmap={bitmap} label={live ? "键盘 OLED 实时画面" : "键盘 OLED 品牌预览"}/>
  </div>;
}
