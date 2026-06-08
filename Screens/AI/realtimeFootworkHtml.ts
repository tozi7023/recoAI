export const footworkSetHtml = `
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
html,body{margin:0;padding:0;background:#000;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;}
#wrap{position:relative;width:100vw;height:100vh;background:#000;}
video,canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;}
#label{position:absolute;top:76px;left:14px;right:14px;z-index:20;color:#fff;background:rgba(17,24,39,.78);border:1px solid rgba(52,211,153,.32);border-radius:14px;padding:10px 12px;font-size:13px;line-height:1.45;}
#bottom{position:absolute;bottom:112px;left:14px;right:14px;z-index:20;color:#D1FAE5;background:rgba(17,24,39,.70);border-radius:14px;padding:10px 12px;font-size:12px;line-height:1.4;}
</style>
</head>
<body>
<div id="wrap">
  <video id="video" autoplay playsinline muted></video>
  <canvas id="frame"></canvas>
  <canvas id="guide"></canvas>
  <div id="label">카메라 준비 중...</div>
  <div id="bottom">전신과 단식 코트 반면의 선이 오버레이 안에 들어오게 맞춰주세요.</div>
</div>

<script>
(() => {
  const video = document.getElementById('video');
  const frameCanvas = document.getElementById('frame');
  const guideCanvas = document.getElementById('guide');
  const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
  const guideCtx = guideCanvas.getContext('2d');
  const label = document.getElementById('label');
  const bottom = document.getElementById('bottom');

  let running = false;
  let courtDetected = false;
  let courtConfidence = 0;
  let currentFacing = 'environment';
  let stream = null;
  let currentZone = 'CENTER';
  let zoneEnteredAt = Date.now();
  let lastCenterStableAt = Date.now();
  let centerStableStartedAt = Date.now();
  let lastGray = null;
  let lastStepAt = 0;
  let frameTimer = null;

  function post(type, payload = {}) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type, ...payload }));
    }
  }

  function luma(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function stopStream() {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    if (frameTimer) {
      clearInterval(frameTimer);
      frameTimer = null;
    }
  }

  function resize() {
    if (!video.videoWidth || !video.videoHeight) return;
    frameCanvas.width = video.videoWidth;
    frameCanvas.height = video.videoHeight;
    guideCanvas.width = video.videoWidth;
    guideCanvas.height = video.videoHeight;
    drawGuide();
  }

  function drawGuide() {
    const w = guideCanvas.width || 1280;
    const h = guideCanvas.height || 720;
    const left = w * 0.18;
    const right = w * 0.82;
    const top = h * 0.20;
    const bottomY = h * 0.82;

    guideCtx.clearRect(0, 0, w, h);
    guideCtx.lineWidth = 4;
    guideCtx.strokeStyle = courtDetected ? 'rgba(52,211,153,.95)' : 'rgba(251,191,36,.95)';
    guideCtx.strokeRect(left, top, right - left, bottomY - top);

    guideCtx.setLineDash([12, 10]);
    guideCtx.beginPath();
    guideCtx.moveTo((left + right) / 2, top);
    guideCtx.lineTo((left + right) / 2, bottomY);
    guideCtx.stroke();

    guideCtx.beginPath();
    guideCtx.moveTo(left, h * 0.60);
    guideCtx.lineTo(right, h * 0.60);
    guideCtx.stroke();
    guideCtx.setLineDash([]);

    guideCtx.fillStyle = 'rgba(255,255,255,.94)';
    guideCtx.font = 'bold 20px sans-serif';
    guideCtx.fillText(currentFacing === 'user' ? '전면카메라 기준선' : '후방카메라 기준선', left, top - 12);
  }

  async function startCamera(facing = currentFacing) {
    try {
      stopStream();
      courtDetected = false;
      lastGray = null;
      label.textContent = facing === 'user' ? '전면카메라 준비 중...' : '후방카메라 준비 중...';

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('navigator.mediaDevices.getUserMedia is not available');
      }

      const primaryConstraints = {
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      };

      try {
        stream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
      } catch (firstError) {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      currentFacing = facing;
      video.srcObject = stream;
      video.onloadedmetadata = () => {
        video.play && video.play();
        resize();
        label.textContent = currentFacing === 'user'
          ? '전면카메라가 켜졌습니다. 코트 선을 오버레이에 맞춰주세요.'
          : '후방카메라가 켜졌습니다. 코트 선을 오버레이에 맞춰주세요.';
        post('CAMERA_READY', { facing: currentFacing });
        frameTimer = setInterval(processFrame, 300);
      };
    } catch (e) {
      label.textContent = '카메라 실행 실패: 권한 또는 WebView 카메라 접근을 확인해주세요.';
      bottom.textContent = String(e && e.message ? e.message : e);
      post('ERROR', { message: '카메라 실행 실패: 권한 또는 WebView 카메라 접근을 확인해주세요.' });
    }
  }

  function detectCourt(data, width, height) {
    const left = Math.floor(width * 0.18);
    const right = Math.floor(width * 0.82);
    const top = Math.floor(height * 0.20);
    const bottomY = Math.floor(height * 0.82);
    let verticalHits = 0;
    let horizontalHits = 0;

    for (let x = left; x < right; x += 12) {
      let count = 0;
      for (let y = top; y < bottomY; y += 8) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (luma(r, g, b) > 175 && max - min < 34) count++;
      }
      if (count > 7) verticalHits++;
    }

    for (let y = top; y < bottomY; y += 12) {
      let count = 0;
      for (let x = left; x < right; x += 8) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (luma(r, g, b) > 175 && max - min < 34) count++;
      }
      if (count > 7) horizontalHits++;
    }

    return Math.max(0, Math.min(1, (verticalHits / 18) * 0.55 + (horizontalHits / 14) * 0.45));
  }

  function detectMotionEvent() {
    const sampleW = 96;
    const sampleH = 160;
    const tmp = document.createElement('canvas');
    tmp.width = sampleW;
    tmp.height = sampleH;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(video, 0, 0, sampleW, sampleH);
    const sampled = tctx.getImageData(0, 0, sampleW, sampleH);
    const gray = new Uint8Array(sampleW * sampleH);

    for (let i = 0; i < sampled.data.length; i += 4) {
      gray[i / 4] = luma(sampled.data[i], sampled.data[i + 1], sampled.data[i + 2]);
    }

    if (!lastGray) {
      lastGray = gray;
      return;
    }

    let moveCount = 0;
    let sumX = 0;
    let sumY = 0;
    let diffAccum = 0;

    for (let y = 0; y < sampleH; y += 2) {
      for (let x = 0; x < sampleW; x += 2) {
        const idx = y * sampleW + x;
        const diff = Math.abs(gray[idx] - lastGray[idx]);
        if (diff > 24) {
          moveCount++;
          sumX += x;
          sumY += y;
          diffAccum += diff;
        }
      }
    }

    lastGray = gray;
    if (moveCount < 45) return;

    const cx = (sumX / moveCount) / sampleW;
    const cy = (sumY / moveCount) / sampleH;

    let zone = 'CENTER';
    if (cy < 0.35 && cx < 0.5) zone = 'BACK_LEFT';
    else if (cy < 0.35 && cx >= 0.5) zone = 'BACK_RIGHT';
    else if (cy > 0.70 && cx < 0.5) zone = 'FRONT_LEFT';
    else if (cy > 0.70 && cx >= 0.5) zone = 'FRONT_RIGHT';
    else if (cx < 0.35) zone = 'MID_LEFT';
    else if (cx > 0.65) zone = 'MID_RIGHT';

    const now = Date.now();
    if (now - lastStepAt < 450) return;

    const balanceScore = Math.max(50, Math.min(95, 100 - diffAccum / 24));

    if (zone !== currentZone) {
      const dwellMs = now - zoneEnteredAt;

      if (currentZone !== 'CENTER') {
        post('STEP_EVENT', {
          event: {
            ts: now,
            zone: currentZone,
            dwellMs,
            splitStepDetected: (zoneEnteredAt - centerStableStartedAt) >= 150 && (zoneEnteredAt - centerStableStartedAt) <= 900,
            reactionMs: Math.max(250, Math.min(1600, zoneEnteredAt - lastCenterStableAt)),
            recoveryToCenterMs: zone === 'CENTER' ? dwellMs : undefined,
            kneeAngleMin: 122,
            trunkLeanDeg: 15,
            balanceScore: Math.round(balanceScore),
            confidence: Number(courtConfidence.toFixed(2)),
          },
        });
        lastStepAt = now;
      }

      if (zone === 'CENTER') {
        centerStableStartedAt = now;
        lastCenterStableAt = now;
      }

      currentZone = zone;
      zoneEnteredAt = now;
    } else if (zone === 'CENTER' && now - centerStableStartedAt > 240) {
      lastCenterStableAt = now;
    }
  }

  function processFrame() {
    if (!video.videoWidth || !video.videoHeight) return;
    if (frameCanvas.width !== video.videoWidth) resize();

    frameCtx.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
    const img = frameCtx.getImageData(0, 0, frameCanvas.width, frameCanvas.height);

    courtConfidence = detectCourt(img.data, img.width, img.height);
    const nextDetected = courtConfidence >= 0.62;

    if (nextDetected !== courtDetected) {
      courtDetected = nextDetected;
      drawGuide();
    }

    if (courtDetected) {
      label.textContent = '코트가 인식되었습니다. 세트 시작이 가능합니다.';
      bottom.textContent = '전신을 유지한 상태로 세트 시작 버튼을 눌러주세요.';
      post('COURT_DETECTED', { confidence: courtConfidence, facing: currentFacing });
    } else {
      label.textContent = '코트 인식 중입니다. 흰 선을 오버레이에 맞춰주세요.';
      bottom.textContent = '조명이 어둡거나 선이 화면 밖에 있으면 인식률이 낮아집니다.';
      post('COURT_DETECTION_PROGRESS', { confidence: courtConfidence, detail: '코트 인식 중입니다.', facing: currentFacing });
    }

    if (running && courtDetected) {
      detectMotionEvent();
    }
  }

  window.__RECO_FOOTWORK_START = function() {
    running = true;
    currentZone = 'CENTER';
    zoneEnteredAt = Date.now();
    centerStableStartedAt = Date.now();
    lastCenterStableAt = Date.now();
    lastGray = null;
    label.textContent = '세트 분석 중입니다.';
    bottom.textContent = '전신이 화면 밖으로 나가지 않게 유지해주세요.';
    post('SET_RUNNING', { at: Date.now() });
  };

  window.__RECO_FOOTWORK_STOP = function() {
    running = false;
    label.textContent = '세트 종료. 결과를 계산 중입니다.';
    bottom.textContent = '잠시 후 앱 화면에 피드백이 표시됩니다.';
    post('SET_STOPPED', { at: Date.now() });
  };

  window.__RECO_SWITCH_CAMERA = function() {
    const next = currentFacing === 'environment' ? 'user' : 'environment';
    running = false;
    post('CAMERA_SWITCHING', { facing: next });
    startCamera(next);
  };

  startCamera(currentFacing);
})();
</script>
</body>
</html>
`;
