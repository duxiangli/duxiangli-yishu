/**
 * 摄像头扫码（无 GMS 依赖）。
 *
 * - 画面用 getUserMedia 取，识别交给外部注入的纯 JS 解码器（移动壳入口注册 jsQR）；
 *   严禁引入依赖 Google Play Services 的 MLKit 插件，保证国产安卓机也能扫。
 * - 本模块只负责取流、抽帧与停止；解码器缺失时给出明确中文提示。
 */
import { isPairingString } from "@/lib/pairing";

export type QrDecoder = (data: Uint8ClampedArray, width: number, height: number) => string | null;

let decoder: QrDecoder | null = null;

export function registerQrDecoder(next: QrDecoder | null): void {
  decoder = next;
}

export function getQrDecoder(): QrDecoder | null {
  return decoder;
}

export interface ScanOptions {
  /** 抽帧间隔（毫秒）。 */
  intervalMs?: number;
  /** 单次扫描最长等待（毫秒）。 */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * 取景框容器。传入时把摄像头画面挂进去让用户对准二维码；
   * 不传也能扫（画外抽帧仍有效），但用户看不到画面，实战中极易超时。
   */
  container?: HTMLElement | null;
}

/** 是否是桌面端配对二维码扫出来的内容。 */
export function isPairingScanResult(value: unknown): value is string {
  return isPairingString(value);
}

/**
 * 打开后置摄像头并持续抽帧，直到解出配对串为止。
 * 失败一律抛中文 Error，由引导页直接展示。
 */
export async function scanPairingCode(options: ScanOptions = {}): Promise<string> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("当前设备不支持摄像头扫码，请改用粘贴配对口令或手动输入。");
  }
  if (!decoder) throw new Error("扫码组件未就绪，请改用粘贴配对口令或手动输入。");
  const intervalMs = options.intervalMs ?? 250;
  const timeoutMs = options.timeoutMs ?? 30000;
  const stream = await navigator.mediaDevices
    .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
    .catch(() => {
      throw new Error("无法打开摄像头，请在系统设置里给易书授予相机权限后重试。");
    });
  const video = document.createElement("video");
  video.setAttribute("playsinline", "true");
  video.autoplay = true;
  video.muted = true;
  video.srcObject = stream;
  const container = options.container ?? null;
  if (container) {
    video.style.display = "block";
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "cover";
    container.replaceChildren(video);
    container.dataset.scanPreview = "active";
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
    if (container && video.parentElement === container) container.replaceChildren();
    if (container) delete container.dataset.scanPreview;
  };
  try {
    await video.play();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (options.signal?.aborted) throw new Error("已取消扫码。");
      if (Date.now() > deadline) throw new Error("扫码超时，请把二维码放进取景框中央重试。");
      if (video.readyState >= 2 && video.videoWidth > 0 && context) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const text = decoder(image.data, image.width, image.height);
        if (isPairingScanResult(text)) return text;
      }
      await new Promise((resolve) => window.setTimeout(resolve, intervalMs));
    }
  } finally {
    stop();
  }
}
