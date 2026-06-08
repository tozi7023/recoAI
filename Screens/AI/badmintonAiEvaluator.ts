export type PoseLandmark = {
  x: number;
  y: number;
  visibility?: number;
};

export type CourtCalibration = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerX: number;
  serviceY: number;
  confidence: number;
};

export type PoseSnapshot = {
  ts: number;
  landmarks: Partial<Record<string, PoseLandmark>>;
  court: CourtCalibration;
};

export type AiFootworkEvaluation = {
  totalScore: number;
  postureScore: number;
  footworkScore: number;
  swingScore: number;
  courtScore: number;
  playerScore: number;
  detectedStepCount: number;
  strengths: string[];
  weaknesses: string[];
  overall: string;
  postureDetail: string;
  footworkDetail: string;
  swingDetail: string;
  proComparison: string;
  recommendedDrill: string;
};

const PRO_REFERENCE = {
  readyKneeAngle: { min: 105, max: 145 },
  lungeKneeAngle: { min: 80, max: 125 },
  trunkLean: { min: 8, max: 26 },
  recoveryMs: { excellent: 900, weak: 1800 },
};

function clamp(value: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, value));
}

function avg(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function angle(a?: PoseLandmark, b?: PoseLandmark, c?: PoseLandmark) {
  if (!a || !b || !c) return undefined;

  const ab = { x: a.x - b.x, y: a.y - b.y };
  const cb = { x: c.x - b.x, y: c.y - b.y };
  const dot = ab.x * cb.x + ab.y * cb.y;
  const abLen = Math.sqrt(ab.x * ab.x + ab.y * ab.y);
  const cbLen = Math.sqrt(cb.x * cb.x + cb.y * cb.y);

  if (!abLen || !cbLen) return undefined;

  const cos = clamp(dot / (abLen * cbLen), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

function distance(a?: PoseLandmark, b?: PoseLandmark) {
  if (!a || !b) return undefined;
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function midpoint(a?: PoseLandmark, b?: PoseLandmark): PoseLandmark | undefined {
  if (!a || !b) return undefined;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visibility: Math.min(a.visibility ?? 1, b.visibility ?? 1) };
}

function rangeScore(value: number | undefined, min: number, max: number) {
  if (value === undefined || Number.isNaN(value)) return 62;
  if (value >= min && value <= max) return 100;
  const center = (min + max) / 2;
  const width = (max - min) / 2;
  const diff = Math.abs(value - center) - width;
  return clamp(100 - diff * 2.2, 35, 100);
}

function lowerBodyCenter(snapshot: PoseSnapshot) {
  const l = snapshot.landmarks;
  return midpoint(l.left_hip, l.right_hip) ?? midpoint(l.left_knee, l.right_knee) ?? midpoint(l.left_ankle, l.right_ankle);
}

function courtZone(snapshot: PoseSnapshot) {
  const center = lowerBodyCenter(snapshot);
  if (!center) return 'UNKNOWN';

  const { court } = snapshot;
  const nx = (center.x - court.left) / Math.max(0.001, court.right - court.left);
  const ny = (center.y - court.top) / Math.max(0.001, court.bottom - court.top);

  if (ny < 0.34 && nx < 0.5) return 'BACK_LEFT';
  if (ny < 0.34 && nx >= 0.5) return 'BACK_RIGHT';
  if (ny > 0.67 && nx < 0.5) return 'FRONT_LEFT';
  if (ny > 0.67 && nx >= 0.5) return 'FRONT_RIGHT';
  if (nx < 0.38) return 'MID_LEFT';
  if (nx > 0.62) return 'MID_RIGHT';
  return 'CENTER';
}

function playerVisibilityScore(snapshot: PoseSnapshot) {
  const required = [
    'left_shoulder',
    'right_shoulder',
    'left_hip',
    'right_hip',
    'left_knee',
    'right_knee',
    'left_ankle',
    'right_ankle',
  ];

  const visible = required.filter((key) => (snapshot.landmarks[key]?.visibility ?? 0) >= 0.45).length;
  return clamp((visible / required.length) * 100);
}

function estimatePostureScore(snapshots: PoseSnapshot[]) {
  const kneeScores: number[] = [];
  const trunkScores: number[] = [];
  const balanceScores: number[] = [];
  const visibilityScores: number[] = [];

  for (const snapshot of snapshots) {
    const l = snapshot.landmarks;
    const leftKnee = angle(l.left_hip, l.left_knee, l.left_ankle);
    const rightKnee = angle(l.right_hip, l.right_knee, l.right_ankle);
    const kneeMin = Math.min(leftKnee ?? 180, rightKnee ?? 180);

    const shoulderMid = midpoint(l.left_shoulder, l.right_shoulder);
    const hipMid = midpoint(l.left_hip, l.right_hip);

    let trunkLean = 15;
    if (shoulderMid && hipMid) {
      const dx = Math.abs(shoulderMid.x - hipMid.x);
      const dy = Math.abs(shoulderMid.y - hipMid.y);
      trunkLean = (Math.atan2(dx, Math.max(0.001, dy)) * 180) / Math.PI;
    }

    const ankleWidth = distance(l.left_ankle, l.right_ankle) ?? 0.18;
    const shoulderWidth = distance(l.left_shoulder, l.right_shoulder) ?? 0.18;
    const stanceRatio = ankleWidth / Math.max(0.001, shoulderWidth);
    const balanceScore = clamp(100 - Math.abs(stanceRatio - 1.35) * 35, 45, 100);

    kneeScores.push(
      Math.max(
        rangeScore(kneeMin, PRO_REFERENCE.readyKneeAngle.min, PRO_REFERENCE.readyKneeAngle.max),
        rangeScore(kneeMin, PRO_REFERENCE.lungeKneeAngle.min, PRO_REFERENCE.lungeKneeAngle.max),
      ),
    );
    trunkScores.push(rangeScore(trunkLean, PRO_REFERENCE.trunkLean.min, PRO_REFERENCE.trunkLean.max));
    balanceScores.push(balanceScore);
    visibilityScores.push(playerVisibilityScore(snapshot));
  }

  return {
    postureScore: Math.round(avg(kneeScores) * 0.38 + avg(trunkScores) * 0.25 + avg(balanceScores) * 0.22 + avg(visibilityScores) * 0.15),
    playerScore: Math.round(avg(visibilityScores)),
  };
}

function estimateFootworkScore(snapshots: PoseSnapshot[], events: any[]) {
  if (snapshots.length < 2) {
    const splitRate = events.length ? events.filter((e) => e.splitStepDetected).length / events.length : 0.5;
    const zoneCoverage = new Set(events.map((e) => e.zone)).size;
    return {
      footworkScore: Math.round(clamp((zoneCoverage / 7) * 100 * 0.45 + splitRate * 100 * 0.35 + 65 * 0.2)),
      detectedStepCount: events.length,
      averageRecoveryMs: 0,
      zoneCoverage,
      splitStepRate: splitRate,
    };
  }

  const zones = snapshots.map(courtZone);
  const uniqueZones = new Set(zones.filter((zone) => zone !== 'UNKNOWN'));
  const stepChanges: number[] = [];

  for (let i = 1; i < zones.length; i += 1) {
    if (zones[i] !== zones[i - 1]) stepChanges.push(snapshots[i].ts);
  }

  const intervals = stepChanges.slice(1).map((ts, index) => ts - stepChanges[index]);
  const splitStepHits = intervals.filter((ms) => ms >= 350 && ms <= 950).length;
  const splitStepRate = intervals.length ? splitStepHits / intervals.length : 0.5;
  const movementCoverageScore = clamp((uniqueZones.size / 7) * 100, 35, 100);

  const recoverySamples: number[] = [];
  let lastNonCenterTs = 0;
  for (let i = 0; i < zones.length; i += 1) {
    if (zones[i] !== 'CENTER' && zones[i] !== 'UNKNOWN') lastNonCenterTs = snapshots[i].ts;
    if (zones[i] === 'CENTER' && lastNonCenterTs) {
      recoverySamples.push(snapshots[i].ts - lastNonCenterTs);
      lastNonCenterTs = 0;
    }
  }

  const averageRecoveryMs = Math.round(avg(recoverySamples));
  const recoveryScore = averageRecoveryMs
    ? clamp(100 - ((averageRecoveryMs - PRO_REFERENCE.recoveryMs.excellent) / (PRO_REFERENCE.recoveryMs.weak - PRO_REFERENCE.recoveryMs.excellent)) * 55, 45, 100)
    : 66;

  return {
    footworkScore: Math.round(movementCoverageScore * 0.35 + splitStepRate * 100 * 0.3 + recoveryScore * 0.35),
    detectedStepCount: stepChanges.length,
    averageRecoveryMs,
    zoneCoverage: uniqueZones.size,
    splitStepRate,
  };
}

function estimateSwingScore(snapshots: PoseSnapshot[]) {
  if (!snapshots.length) return 68;

  const shoulderOpenScores: number[] = [];
  const racketReadyScores: number[] = [];

  for (const snapshot of snapshots) {
    const l = snapshot.landmarks;
    const shoulderWidth = distance(l.left_shoulder, l.right_shoulder) ?? 0.15;
    const hipWidth = distance(l.left_hip, l.right_hip) ?? 0.15;
    const wristHeight = Math.min(l.left_wrist?.y ?? 1, l.right_wrist?.y ?? 1);
    const shoulderHeight = avg([l.left_shoulder?.y, l.right_shoulder?.y].filter((v): v is number => typeof v === 'number'));

    const racketReady = shoulderHeight ? clamp((shoulderHeight - wristHeight + 0.1) * 240, 35, 100) : 65;
    const shoulderOpenApprox = Math.abs(shoulderWidth - hipWidth) * 240;

    shoulderOpenScores.push(rangeScore(shoulderOpenApprox, 28, 85));
    racketReadyScores.push(racketReady);
  }

  return Math.round(avg(shoulderOpenScores) * 0.45 + avg(racketReadyScores) * 0.55);
}

export function evaluateBadmintonAiSet(params: {
  snapshots?: PoseSnapshot[];
  events?: any[];
  courtConfidence?: number;
}): AiFootworkEvaluation {
  const snapshots = params.snapshots ?? [];
  const events = params.events ?? [];
  const posture = estimatePostureScore(snapshots);
  const footwork = estimateFootworkScore(snapshots, events);
  const swingScore = estimateSwingScore(snapshots);
  const courtScore = Math.round(clamp((params.courtConfidence ?? 0.76) * 100));
  const playerScore = snapshots.length ? posture.playerScore : 62;

  const fallbackPosture = events.length
    ? Math.round(clamp(avg(events.map((e) => e.balanceScore).filter((v): v is number => typeof v === 'number')) || 70))
    : 65;

  const postureScore = snapshots.length ? posture.postureScore : fallbackPosture;

  const totalScore = Math.round(
    postureScore * 0.32 +
      footwork.footworkScore * 0.34 +
      swingScore * 0.22 +
      courtScore * 0.12,
  );

  const strengths: string[] = [];
  const weaknesses: string[] = [];

  if (postureScore >= 78) strengths.push('준비 자세와 중심 유지가 안정적입니다.');
  else weaknesses.push('준비 자세가 높아지는 구간이 있어 첫 출발이 늦어질 수 있습니다.');

  if (footwork.footworkScore >= 78) strengths.push('코트 복귀와 방향 전환 리듬이 좋습니다.');
  else weaknesses.push('중앙 복귀와 다음 볼 준비 연결이 늦어지는 구간이 있습니다.');

  if (swingScore >= 78) strengths.push('이동 후 라켓 준비와 스윙 연결이 좋은 편입니다.');
  else weaknesses.push('이동 중 라켓 준비가 늦어져 스윙 타이밍이 밀릴 수 있습니다.');

  const overall =
    totalScore >= 85
      ? '프로 선수 기준에 가까운 안정적인 풋워크 리듬입니다. 낮은 중심, 빠른 복귀, 스윙 준비가 잘 연결됩니다.'
      : totalScore >= 70
        ? '전체적인 흐름은 좋지만 프로 선수들과 비교하면 복귀 후 준비 자세의 일관성이 더 필요합니다.'
        : '현재는 움직임과 스윙 준비가 분리되는 경향이 있어, 코트 이동 후 바로 라켓을 세우는 습관부터 보완하는 것이 좋습니다.';

  return {
    totalScore,
    postureScore,
    footworkScore: footwork.footworkScore,
    swingScore,
    courtScore,
    playerScore,
    detectedStepCount: footwork.detectedStepCount,
    strengths,
    weaknesses,
    overall,
    postureDetail:
      postureScore >= 78
        ? `자세 점수는 ${postureScore}점입니다. 무릎 굽힘, 상체 기울기, 착지 균형이 비교적 안정적입니다.`
        : `자세 점수는 ${postureScore}점입니다. 프로 선수들은 준비 자세에서 무릎을 낮추고 상체를 전방으로 둔 채 출발하므로, 낮은 중심 유지가 필요합니다.`,
    footworkDetail:
      footwork.footworkScore >= 78
        ? `풋워크 점수는 ${footwork.footworkScore}점입니다. ${footwork.zoneCoverage}개 구역 이동이 감지되어 코트 커버가 안정적입니다.`
        : `풋워크 점수는 ${footwork.footworkScore}점입니다. 중앙 복귀 속도와 스플릿 스텝 타이밍을 더 일정하게 만들어야 합니다.`,
    swingDetail:
      swingScore >= 78
        ? `스윙 점수는 ${swingScore}점입니다. 이동 후 손목과 어깨 위치가 비교적 빠르게 준비됩니다.`
        : `스윙 점수는 ${swingScore}점입니다. 이동 중 라켓 헤드가 늦게 올라오는 구간이 있어, 풋워크 드릴에 라켓 준비 동작을 함께 넣는 것이 좋습니다.`,
    proComparison:
      snapshots.length > 0
        ? 'ML Kit 관절 좌표를 기준으로 프로 선수의 낮은 중심, 빠른 중앙 복귀, 이동 중 라켓 준비 패턴과 비교했습니다.'
        : '관절 좌표를 충분히 확보하지 못해 세트 이벤트 기반으로 프로 선수의 낮은 중심, 빠른 중앙 복귀, 이동 중 라켓 준비 패턴과 비교했습니다.',
    recommendedDrill:
      footwork.footworkScore < 72
        ? '랜덤 6코너 풋워크 20초 x 5세트 후, 매 이동마다 중앙 복귀를 강제하세요.'
        : postureScore < 72
          ? '낮은 준비 자세 유지 30초 + 런지 정지 2초 드릴을 반복하세요.'
          : '4코너 풋워크에 스윙 준비 동작을 결합해 20초 x 5세트 수행하세요.',
  };
}
