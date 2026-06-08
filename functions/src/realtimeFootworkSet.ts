import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";

if (admin.apps.length === 0) {
  admin.initializeApp();
}

type StepEvent = {
  ts: number;
  zone: string;
  dwellMs: number;
  splitStepDetected: boolean;
  reactionMs?: number;
  recoveryToCenterMs?: number;
  balanceScore?: number;
  confidence?: number;
};

type FootworkSetInput = {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  calibrationScore: number;
  conditions: {
    fullBodyVisible: boolean;
    singlePlayerOnly: boolean;
    indoorLightingOk: boolean;
    courtDetected: boolean;
  };
  events: StepEvent[];
};

function avg(nums: number[]) {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
}

function summarize(payload: FootworkSetInput) {
  const reaction = avg(
    payload.events
      .map((v) => v.reactionMs)
      .filter((v): v is number => typeof v === "number"),
  );

  const recovery = avg(
    payload.events
      .map((v) => v.recoveryToCenterMs)
      .filter((v): v is number => typeof v === "number"),
  );

  const balance = avg(
    payload.events
      .map((v) => v.balanceScore)
      .filter((v): v is number => typeof v === "number"),
  );

  const splitRate = payload.events.length
    ? payload.events.filter((v) => v.splitStepDetected).length / payload.events.length
    : 0;

  const zoneCoverage = new Set(payload.events.map((v) => v.zone)).size;

  const postureScore = Math.round(
    balance * 0.5 +
      (reaction < 650 ? 90 : 68) * 0.2 +
      (recovery < 1200 ? 90 : 68) * 0.3,
  );

  const footworkScore = Math.round(
    (reaction < 650 ? 85 : 60) * 0.35 +
      (recovery < 1200 ? 85 : 60) * 0.3 +
      splitRate * 100 * 0.2 +
      (zoneCoverage / 7) * 100 * 0.15,
  );

  const totalScore = Math.round(postureScore * 0.45 + footworkScore * 0.55);

  return {
    averageReactionMs: Math.round(reaction),
    averageRecoveryMs: Math.round(recovery),
    averageBalanceScore: Math.round(balance),
    splitStepRate: Math.round(splitRate * 100) / 100,
    zoneCoverage,
    postureScore,
    footworkScore,
    totalScore,
  };
}

function buildFeedback(summary: ReturnType<typeof summarize>) {
  const strengths: string[] = [];
  const weaknesses: string[] = [];

  if (summary.averageReactionMs <= 600) {
    strengths.push("첫 출발 타이밍이 빠르고 리듬이 살아 있습니다.");
  }
  if (summary.averageRecoveryMs <= 1100) {
    strengths.push("이동 후 중앙 복귀가 비교적 빠릅니다.");
  }
  if (summary.splitStepRate >= 0.7) {
    strengths.push("스플릿 스텝이 안정적으로 유지되고 있습니다.");
  }
  if (summary.averageBalanceScore >= 78) {
    strengths.push("착지 후 중심 유지가 안정적입니다.");
  }

  if (summary.averageReactionMs > 750) {
    weaknesses.push("첫 반응이 늦어 볼 대응이 한 박자 늦어집니다.");
  }
  if (summary.averageRecoveryMs > 1400) {
    weaknesses.push("복귀가 늦어 다음 타구 준비가 지연됩니다.");
  }
  if (summary.splitStepRate < 0.55) {
    weaknesses.push("스플릿 스텝의 빈도나 타이밍이 일정하지 않습니다.");
  }
  if (summary.averageBalanceScore < 65) {
    weaknesses.push("이동 후 체중 지지와 착지 안정성이 부족합니다.");
  }

  if (!strengths.length) {
    strengths.push("세트 전체 움직임 기록이 정상적으로 수집되었습니다.");
  }
  if (!weaknesses.length) {
    weaknesses.push("큰 약점은 보이지 않지만, 반복 측정으로 안정성을 더 확인해보세요.");
  }

  let drill = "전후좌우 4코너 풋워크를 20초 x 5세트 수행하세요.";
  if (summary.averageReactionMs > 750) {
    drill = "랜덤 방향 콜 풋워크 드릴을 짧고 빠르게 반복해 첫 반응을 끌어올리세요.";
  } else if (summary.averageRecoveryMs > 1400) {
    drill = "각 코너 이동 후 반드시 중앙 복귀를 넣는 왕복 드릴을 권장합니다.";
  } else if (summary.averageBalanceScore < 65) {
    drill = "런지 후 1초 정지 드릴로 착지 안정성을 먼저 올리세요.";
  }

  let headline = "전반적으로 안정적인 풋워크 세트였습니다.";
  if (summary.totalScore >= 85) {
    headline = "반응 속도와 복귀가 모두 좋은 상급자형 풋워크입니다.";
  } else if (summary.totalScore < 65) {
    headline = "기본 리듬은 있으나 준비자세와 복귀 완성도를 더 끌어올릴 필요가 있습니다.";
  }

  return { headline, strengths, weaknesses, drill };
}

export const analyzeFootworkSet = onCall(
  {
    region: "asia-northeast3",
    timeoutSeconds: 30,
    memory: "256MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const payload = request.data?.payload as FootworkSetInput | undefined;

    if (!payload) {
      throw new HttpsError("invalid-argument", "payload가 없습니다.");
    }

    if (
      !payload.conditions?.courtDetected ||
      !payload.conditions?.singlePlayerOnly ||
      !payload.conditions?.fullBodyVisible
    ) {
      throw new HttpsError("failed-precondition", "촬영 조건이 맞지 않습니다.");
    }

    if (!Array.isArray(payload.events) || payload.events.length === 0) {
      throw new HttpsError("invalid-argument", "풋워크 이벤트가 없습니다.");
    }

    const summary = summarize(payload);
    const feedback = buildFeedback(summary);

    const compactEvents = payload.events.slice(0, 20).map((event) => ({
      ts: event.ts,
      zone: event.zone,
      splitStepDetected: event.splitStepDetected,
      reactionMs: event.reactionMs ?? null,
      recoveryToCenterMs: event.recoveryToCenterMs ?? null,
      balanceScore: event.balanceScore ?? null,
      confidence: event.confidence ?? null,
    }));

    await admin
      .firestore()
      .collection("artifacts")
      .doc("reco-app-main")
      .collection("users")
      .doc(request.auth.uid)
      .collection("footworkSets")
      .doc(payload.sessionId)
      .set({
        sessionId: payload.sessionId,
        startedAt: payload.startedAt,
        endedAt: payload.endedAt,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        calibrationScore: payload.calibrationScore,
        conditions: payload.conditions,
        eventCount: payload.events.length,
        summary,
        feedback,
        events: compactEvents,
        schemaVersion: 1,
      });

    return { ok: true, summary, feedback };
  },
);
