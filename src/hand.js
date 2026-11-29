// Camera → MediaPipe hand landmarks → debugger gestures. Adapted from Glide's track.js for a web page.
// The model and MediaPipe's engine are served from this site; video never leaves the computer.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { Gestures } from './gestures.js';

/**
 * @param video   a <video> element to show the camera in
 * @param on.frame  (landmarks | null, events) for every camera frame
 * @param on.status ('loading' | 'ready' | 'denied' | 'no-camera' | 'error', detail)
 * @returns stop()
 */
export async function track(video, on) {
  on.status?.('loading');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: 'user' }, audio: false });
  } catch (err) {
    on.status?.(err?.name === 'NotAllowedError' ? 'denied' : 'no-camera');
    return () => {};
  }
  let landmarker;
  try {
    const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe', location.href).href);
    const create = (delegate) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: new URL('models/hand_landmarker.task', location.href).href, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      landmarker = await create('GPU');
    } catch {
      landmarker = await create('CPU');
    }
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    on.status?.('error', String(err?.message ?? err));
    return () => {};
  }

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play().catch(() => {});
  on.status?.('ready');

  let stopped = false;
  let lastT = -1;
  const gestures = new Gestures();
  const loop = () => {
    if (stopped) return;
    if (video.readyState >= 2) {
      const t = Math.max(performance.now(), lastT + 1); // MediaPipe needs strictly increasing timestamps
      lastT = t;
      const aspect = (video.videoWidth || 4) / (video.videoHeight || 3);
      const lm = landmarker.detectForVideo(video, t).landmarks[0] ?? null;
      on.frame(lm, gestures.update(lm, aspect, t));
    }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop);
    else requestAnimationFrame(loop);
  };
  loop();

  return () => {
    stopped = true;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    landmarker.close();
  };
}
